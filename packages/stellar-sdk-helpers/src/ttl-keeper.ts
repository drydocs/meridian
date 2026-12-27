// TTL keep-alive keeper for Meridian vaults (#1605).
//
// Vault position entries (`Entry(Address)` and `Principal(Address)`) have a
// 120-day TTL bump with a 113-day threshold. If a passive saver does not
// interact with the vault for a quarter, their entries can archive: an
// archived `Principal` reads as 0 (charging performance fees on the whole
// withdrawal) and `Entry` re-stamps as a first deposit.
//
// This keeper runs daily, reads tracked holders from the position snapshot
// store (up to 25 per run, rotating across runs), simulates
// `extend_position_ttl(holder)` on every known Meridian vault, restores any
// archived entries via `RestoreFootprint` when simulation returns a
// `restorePreamble`, skips holders whose entries are not near expiry, and
// calls `extend_position_ttl(signer)` once per vault so the vault instance
// itself is bumped.

import {
  Address,
  Contract,
  Keypair,
  TransactionBuilder,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { APP_NETWORK, withRaceTimeout } from "@meridian/shared";
import { createPooledRpcServer } from "./rpc-pool";
import {
  consoleLogger,
  errorMessage,
  parsePositiveInt,
  withKeeperRetry,
  type KeeperLogger,
} from "./keeper-retry";
import {
  createInMemoryKeeperStateStore,
  parseSubmissionTtlMs,
  SubmissionLease,
  submissionStateKey,
  type KeeperStateStore,
} from "./keeper-state";
import {
  isTransientKeeperError,
  KEEPER_BASE_FEE_STROOPS,
  SubmissionInFlightError,
  submitKeeperOperation,
  type KeeperRpcServer,
  type KeeperSubmissionHooks,
  type KeeperTxConfig,
} from "./keeper-tx";
import { KNOWN_POOLS } from "./known-pools";
import {
  createInMemoryPositionSnapshotStore,
  trackedUsersKey,
  type PositionSnapshotStore,
} from "./position-snapshots";
import { getRestorePreamble } from "./tx";
import type { StellarNetwork } from "./types";

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 1_000;
const DEFAULT_RPC_TIMEOUT_MS = 10_000;

/** Upper bound on tracked holders processed in one TTL keeper run. */
export const TTL_MAX_HOLDERS_PER_RUN = 25;

/**
 * Matches vault `POSITION_THRESHOLD = 113 * 17_280` ledgers (~113 days).
 * Entries with remaining lifetime above this threshold are not near expiry
 * and are skipped to avoid unnecessary transactions.
 */
export const DEFAULT_TTL_NEAR_EXPIRY_LEDGERS = 113 * 17_280;

export interface TtlKeeperConfig {
  network: StellarNetwork;
  secretKey: string;
  maxAttempts: number;
  baseDelayMs: number;
  rpcTimeoutMs: number;
  submissionTtlMs: number;
  maxHoldersPerRun: number;
  nearExpiryThresholdLedgers: number;
}

export interface TtlVaultTarget {
  vaultId: string;
  vaultContractId: string;
}

export interface TtlKeeperRpcServer extends KeeperRpcServer {
  getLatestLedger?: () => Promise<{ sequence: number }>;
  getLedgerEntries?: (...keys: xdr.LedgerKey[]) => Promise<{
    latestLedger: number;
    entries?: Array<{ liveUntilLedgerSeq?: number }>;
  }>;
}

export interface TtlExtensionSuccess {
  vaultId: string;
  vaultContractId: string;
  address: string;
  kind: "holder" | "instance";
  restored: boolean;
  hash: string;
  ledger: number;
  attempts: number;
}

export interface TtlExtensionSkip {
  vaultId: string;
  vaultContractId: string;
  address: string;
  kind: "holder" | "instance";
  reason: "not_near_expiry" | "in_flight";
}

export interface TtlExtensionFailure {
  vaultId: string;
  vaultContractId: string;
  address: string;
  kind: "holder" | "instance";
  stage: "simulate" | "submit";
  attempts: number;
  error: string;
}

export interface TtlKeeperResult {
  network: StellarNetwork["network"];
  startedAt: string;
  finishedAt: string;
  vaultsChecked: number;
  holdersConsidered: number;
  extended: TtlExtensionSuccess[];
  skipped: TtlExtensionSkip[];
  failures: TtlExtensionFailure[];
}

export interface TtlKeeperDeps {
  server?: TtlKeeperRpcServer;
  snapshotStore?: PositionSnapshotStore;
  stateStore?: KeeperStateStore;
  logger?: KeeperLogger;
  targets?: TtlVaultTarget[];
  now?: () => number;
  /**
   * Optional override for checking whether a holder's entries are near expiry
   * when simulation succeeded without a `restorePreamble`. Returning `false`
   * skips submitting a transaction for that holder.
   */
  isNearExpiry?: (params: {
    vaultId: string;
    vaultContractId: string;
    address: string;
    simulation: rpc.Api.SimulateTransactionResponse;
  }) => Promise<boolean>;
  /** Optional override for transaction submission; used by tests. */
  submitOperation?: (
    contractId: string,
    method: string,
    args: xdr.ScVal[],
    config: KeeperTxConfig,
    server: KeeperRpcServer,
    priorHash?: string,
    hooks?: KeeperSubmissionHooks,
    attempt?: number
  ) => Promise<{ hash: string; ledger: number }>;
}

/**
 * Checks whether the TTL keeper has a signing key configured. Reuses the same
 * permissionless signer key as the accrual keeper.
 */
export function isTtlKeeperConfigured(
  env: Record<string, string | undefined>
): boolean {
  return Boolean(
    env.MERIDIAN_KEEPER_SECRET_KEY?.trim() || env.KEEPER_SECRET_KEY?.trim()
  );
}

export function loadTtlKeeperConfig(
  env: Record<string, string | undefined>
): TtlKeeperConfig {
  const secretKey =
    env.MERIDIAN_KEEPER_SECRET_KEY?.trim() || env.KEEPER_SECRET_KEY?.trim();
  if (!secretKey) {
    throw new Error(
      "MERIDIAN_KEEPER_SECRET_KEY (or KEEPER_SECRET_KEY) is required"
    );
  }
  const configuredHolders = parsePositiveInt(
    env.MERIDIAN_TTL_KEEPER_MAX_HOLDERS,
    TTL_MAX_HOLDERS_PER_RUN,
    "MERIDIAN_TTL_KEEPER_MAX_HOLDERS"
  );
  return {
    network: APP_NETWORK,
    secretKey,
    maxAttempts: parsePositiveInt(
      env.MERIDIAN_KEEPER_MAX_ATTEMPTS,
      DEFAULT_MAX_ATTEMPTS,
      "MERIDIAN_KEEPER_MAX_ATTEMPTS"
    ),
    baseDelayMs: parsePositiveInt(
      env.MERIDIAN_KEEPER_RETRY_BASE_DELAY_MS,
      DEFAULT_BASE_DELAY_MS,
      "MERIDIAN_KEEPER_RETRY_BASE_DELAY_MS"
    ),
    rpcTimeoutMs: parsePositiveInt(
      env.MERIDIAN_KEEPER_RPC_TIMEOUT_MS,
      DEFAULT_RPC_TIMEOUT_MS,
      "MERIDIAN_KEEPER_RPC_TIMEOUT_MS"
    ),
    submissionTtlMs: parseSubmissionTtlMs(env),
    maxHoldersPerRun: Math.min(configuredHolders, TTL_MAX_HOLDERS_PER_RUN),
    nearExpiryThresholdLedgers: parsePositiveInt(
      env.MERIDIAN_TTL_KEEPER_NEAR_EXPIRY_LEDGERS,
      DEFAULT_TTL_NEAR_EXPIRY_LEDGERS,
      "MERIDIAN_TTL_KEEPER_NEAR_EXPIRY_LEDGERS"
    ),
  };
}

/** Every known Meridian vault on `network`. */
export function discoverTtlVaultTargets(
  network: StellarNetwork
): TtlVaultTarget[] {
  const networkKey = network.network === "mainnet" ? "mainnet" : "testnet";
  const pools = KNOWN_POOLS[networkKey];
  return Object.entries(pools)
    .filter(([, meta]) => meta.protocol === "meridian" && meta.contractId)
    .map(([vaultId, meta]) => ({
      vaultId,
      vaultContractId: meta.contractId as string,
    }));
}

async function defaultCheckNearExpiry(
  server: TtlKeeperRpcServer,
  simulation: rpc.Api.SimulateTransactionResponse,
  nearExpiryThresholdLedgers: number,
  rpcTimeoutMs: number
): Promise<boolean> {
  if (typeof server.getLedgerEntries !== "function") {
    return true;
  }
  const txData = (
    simulation as {
      transactionData?: {
        build?: () => xdr.SorobanTransactionData;
      };
    }
  ).transactionData;
  if (!txData || typeof txData.build !== "function") {
    return true;
  }

  let keys: xdr.LedgerKey[];
  try {
    const built = txData.build();
    const footprint = built.resources().footprint();
    keys = [...footprint.readOnly(), ...footprint.readWrite()];
  } catch {
    return true;
  }
  if (keys.length === 0) return false;

  try {
    const res = await withRaceTimeout(
      () => server.getLedgerEntries!(...keys),
      rpcTimeoutMs,
      "Soroban RPC"
    );
    const entries = res.entries ?? [];
    if (entries.length === 0) return true;
    const latestLedger = res.latestLedger;
    // If any entry has remaining lifetime at or below the threshold (or lacks
    // a liveUntilLedgerSeq), it needs extension.
    return entries.some((entry) => {
      if (typeof entry.liveUntilLedgerSeq !== "number") return true;
      return (
        entry.liveUntilLedgerSeq - latestLedger <= nearExpiryThresholdLedgers
      );
    });
  } catch {
    // On a ledger-entry inspection hiccup, err on the side of extending.
    return true;
  }
}

/**
 * Runs one TTL keep-alive pass across all known Meridian vaults:
 * 1. Reads up to `config.maxHoldersPerRun` (capped at 25) tracked holders from
 *    the position snapshot store and rotates them to the back of the set.
 * 2. Simulates `extend_position_ttl(holder)` on every vault:
 *    - If simulation reports `restorePreamble`, submits `RestoreFootprint`
 *      first and then `extend_position_ttl(holder)`.
 *    - If entries are not near expiry, skips the holder without submitting.
 *    - Otherwise submits `extend_position_ttl(holder)`.
 * 3. Calls `extend_position_ttl(signer)` once per vault so the vault instance
 *    itself is bumped.
 */
export async function runTtlKeeper(
  config: TtlKeeperConfig,
  deps: TtlKeeperDeps = {}
): Promise<TtlKeeperResult> {
  const startedAt = new Date().toISOString();
  const logger = deps.logger ?? consoleLogger;
  const now = deps.now ?? Date.now;
  const signer = Keypair.fromSecret(config.secretKey);
  const server: TtlKeeperRpcServer =
    deps.server ??
    (createPooledRpcServer(
      config.network,
      config.rpcTimeoutMs
    ) as unknown as TtlKeeperRpcServer);
  const snapshotStore =
    deps.snapshotStore ?? createInMemoryPositionSnapshotStore();
  const stateStore = deps.stateStore ?? createInMemoryKeeperStateStore();
  const targets = deps.targets ?? discoverTtlVaultTargets(config.network);
  const submitOp = deps.submitOperation ?? submitKeeperOperation;

  const txConfig: KeeperTxConfig = {
    network: config.network,
    secretKey: config.secretKey,
    rpcTimeoutMs: config.rpcTimeoutMs,
    confirmationTimeoutMs: 60_000,
  };

  const maxHolders = Math.min(config.maxHoldersPerRun, TTL_MAX_HOLDERS_PER_RUN);
  const trackedKey = trackedUsersKey(config.network.network);
  const holders = await snapshotStore.listTracked(trackedKey, maxHolders);

  const extended: TtlExtensionSuccess[] = [];
  const skipped: TtlExtensionSkip[] = [];
  const failures: TtlExtensionFailure[] = [];

  async function processAddress(
    target: TtlVaultTarget,
    address: string,
    kind: "holder" | "instance"
  ): Promise<void> {
    const arg = Address.fromString(address).toScVal();
    const stateKey = submissionStateKey(
      "ttl",
      config.network.network,
      target.vaultId,
      kind,
      address
    );
    const context = {
      vaultId: target.vaultId,
      vaultContractId: target.vaultContractId,
      address,
      kind,
    };
    const acquired = await SubmissionLease.acquire({
      store: stateStore,
      key: stateKey,
      submissionTtlMs: config.submissionTtlMs,
      logger,
      context,
    });
    let lease: SubmissionLease | undefined;
    let submissionHooks: KeeperSubmissionHooks;
    if ("error" in acquired) {
      skipped.push({
        vaultId: target.vaultId,
        vaultContractId: target.vaultContractId,
        address,
        kind,
        reason: "in_flight",
      });
      return;
    } else {
      lease = acquired.lease;
      submissionHooks = lease.hooks;
    }

    let restored = false;
    if (kind === "holder") {
      try {
        const account = await withRaceTimeout(
          () => server.getAccount(signer.publicKey()),
          config.rpcTimeoutMs,
          "Soroban RPC"
        );
        const contract = new Contract(target.vaultContractId);
        const probeTx = new TransactionBuilder(account, {
          fee: String(KEEPER_BASE_FEE_STROOPS),
          networkPassphrase: config.network.passphrase,
        })
          .addOperation(contract.call("extend_position_ttl", arg))
          .setTimeout(300)
          .build();
        const simulation = await withRaceTimeout(
          () => server.simulateTransaction(probeTx),
          config.rpcTimeoutMs,
          "Soroban RPC"
        );
        if (rpc.Api.isSimulationError(simulation)) {
          throw new Error(`Simulation failed: ${simulation.error}`);
        }
        const preamble = getRestorePreamble(simulation);
        if (preamble) {
          restored = true;
        } else {
          const nearExpiry = deps.isNearExpiry
            ? await deps.isNearExpiry({
                vaultId: target.vaultId,
                vaultContractId: target.vaultContractId,
                address,
                simulation,
              })
            : await defaultCheckNearExpiry(
                server,
                simulation,
                config.nearExpiryThresholdLedgers,
                config.rpcTimeoutMs
              );
          if (!nearExpiry) {
            await lease?.releaseIfUnsent();
            skipped.push({
              vaultId: target.vaultId,
              vaultContractId: target.vaultContractId,
              address,
              kind,
              reason: "not_near_expiry",
            });
            return;
          }
        }
      } catch (err) {
        await lease?.releaseIfUnsent();
        failures.push({
          vaultId: target.vaultId,
          vaultContractId: target.vaultContractId,
          address,
          kind,
          stage: "simulate",
          attempts: 1,
          error: errorMessage(err),
        });
        return;
      }
    }

    let priorHash: string | undefined;
    try {
      const outcome = await withKeeperRetry(
        (attempt) =>
          submitOp(
            target.vaultContractId,
            "extend_position_ttl",
            [arg],
            txConfig,
            server,
            priorHash,
            submissionHooks,
            attempt
          ).catch((err: unknown) => {
            if (err instanceof SubmissionInFlightError) {
              priorHash = err.sentHash;
            }
            throw err;
          }),
        {
          maxAttempts: config.maxAttempts,
          baseDelayMs: config.baseDelayMs,
          logger,
          context,
          isTransient: isTransientKeeperError,
          logPrefix: "ttl-keeper",
        }
      );

      extended.push({
        vaultId: target.vaultId,
        vaultContractId: target.vaultContractId,
        address,
        kind,
        restored,
        hash: outcome.value.hash,
        ledger: outcome.value.ledger,
        attempts: outcome.attempts,
      });
    } catch (err) {
      if (!priorHash) {
        await lease?.releaseIfUnsent();
      }
      failures.push({
        vaultId: target.vaultId,
        vaultContractId: target.vaultContractId,
        address,
        kind,
        stage: "submit",
        attempts:
          typeof (err as { attempts?: unknown })?.attempts === "number"
            ? (err as { attempts: number }).attempts
            : config.maxAttempts,
        error: errorMessage(err),
      });
    }
  }

  for (const holder of holders) {
    for (const target of targets) {
      await processAddress(target, holder, "holder");
    }
    // Move the visited holder to the back of the rotation sorted set so the
    // next run picks up the oldest-unvisited holders first.
    try {
      await snapshotStore.track(trackedKey, holder, now());
    } catch (err) {
      logger.warn("[ttl-keeper] could not rotate tracked holder", {
        holder,
        error: errorMessage(err),
      });
    }
  }

  // Always call extend_position_ttl once per vault with the keeper signer so
  // the vault instance TTL itself is bumped even when no holders need work.
  for (const target of targets) {
    await processAddress(target, signer.publicKey(), "instance");
  }

  return {
    network: config.network.network,
    startedAt,
    finishedAt: new Date().toISOString(),
    vaultsChecked: targets.length,
    holdersConsidered: holders.length,
    extended,
    skipped,
    failures,
  };
}
