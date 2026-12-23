// Preflight doctor for Meridian keepers.
//
// Validates signer derivation, RPC reachability, on-chain vault admin match,
// state-store access, signer XLM fee balance, and strategy configuration
// before a keeper run attempts any on-chain transaction.
//
// Never logs or returns secret material: all error messages and check details
// are sanitized so secret keys, RPC URLs with embedded tokens, or raw secrets
// cannot leak into logs, CLI output, or HTTP responses.

import { Horizon, Keypair, StrKey } from "@stellar/stellar-sdk";
import {
  APP_NETWORK,
  MAX_ADMIN_SLIPPAGE_BPS,
  MIGRATION_DEFAULT_SLIPPAGE_BPS,
  withRaceTimeout,
} from "@meridian/shared";
import { probeUpstashAlertStateStore } from "./alert-state";
import { buildHorizonServer } from "./horizon";
import { createPooledRpcServer } from "./rpc-pool";
import {
  consoleLogger,
  parseNonNegativeInt,
  parsePositiveInt,
  redactedErrorMessage,
  type KeeperLogger,
} from "./keeper-retry";
import {
  loadKeeperStateStore,
  parseSubmissionTtlMs,
  submissionStateKey,
  type KeeperStateStore,
} from "./keeper-state";
import { expectString, TX_VALIDITY_WINDOW_MS } from "./keeper-tx";
import { KNOWN_POOLS, type KnownPoolMeta } from "./known-pools";
import {
  createUpstashPositionSnapshotStore,
  trackedUsersKey,
  type PositionSnapshotStore,
} from "./position-snapshots";
import { simulateView } from "./tx";
import type { StellarNetwork } from "./types";

export const KEEPER_DOCTOR_TARGETS = [
  "migration",
  "accrual",
  "alert",
  "snapshot",
  "ttl",
] as const;

export type KeeperDoctorTarget = (typeof KEEPER_DOCTOR_TARGETS)[number];

export function isKeeperDoctorTarget(
  value: unknown
): value is KeeperDoctorTarget {
  return (
    typeof value === "string" &&
    (KEEPER_DOCTOR_TARGETS as readonly string[]).includes(value)
  );
}

export type KeeperDoctorCheckStatus = "pass" | "fail" | "blocked";

export type KeeperDoctorCheckId =
  | "signer_derivation"
  | "rpc_reachability"
  | "vault_admin_match"
  | "state_store_access"
  | "fee_balance"
  | "strategy_configuration"
  | "webhook_url"
  | "webhook_signing_secret"
  | "alert_state_store"
  | "horizon_cursor_read"
  | "webhook_probe"
  | "upstash_configuration"
  | "snapshot_store_access";

export interface KeeperDoctorCheck {
  id: KeeperDoctorCheckId;
  status: KeeperDoctorCheckStatus;
  summary: string;
  remediation?: string;
  details?: Record<string, unknown>;
}

export type KeeperDoctorOverallStatus = "pass" | "fail" | "blocked";

export interface KeeperDoctorReport {
  keeper: KeeperDoctorTarget;
  network: StellarNetwork["network"];
  checkedAt: string;
  status: KeeperDoctorOverallStatus;
  ok: boolean;
  /** Public key derived from the configured secret key, if derivation succeeded. */
  signerPublicKey?: string;
  /** Number of tracked users reported by the snapshot keeper doctor, when available. */
  trackedUsers?: number;
  checks: KeeperDoctorCheck[];
  blockedReasons: string[];
}

export interface KeeperDoctorRpcServer {
  getHealth?: () => Promise<{
    status?: string;
    latestLedger?: number;
  }>;
  getLatestLedger?: () => Promise<{ sequence?: number }>;
  simulateTransaction?: unknown;
}

export interface KeeperDoctorStrategyConfig {
  maxAttempts?: number;
  baseDelayMs?: number;
  rpcTimeoutMs?: number;
  minImprovementBps?: number;
  maxSlippageBps?: number;
  submissionTtlMs?: number;
  candidateAdapters?: Record<string, string>;
}

export interface KeeperDoctorOptions {
  keeper?: KeeperDoctorTarget;
  env?: Record<string, string | undefined>;
  network?: StellarNetwork;
  secretKey?: string;
  strategyConfig?: KeeperDoctorStrategyConfig;
  minFeeBalanceXlm?: number;
  rpcTimeoutMs?: number;
  pools?: Record<string, KnownPoolMeta>;
  server?: KeeperDoctorRpcServer;
  simulate?: typeof simulateView;
  stateStore?: KeeperStateStore;
  loadFeeBalanceXlm?: (publicKey: string) => Promise<number | null>;
  /** When true on the alert doctor, sends a signed test webhook POST. */
  probeWebhook?: boolean;
  /** Minimum accepted length for MERIDIAN_ALERT_WEBHOOK_SECRET. */
  minWebhookSecretLength?: number;
  fetchImpl?: typeof fetch;
  /** Overrides the alert state store throwaway set/get/delete probe; used by tests. */
  probeAlertStateStore?: () => Promise<void>;
  /** Overrides the Horizon cursor-window read check; used by tests. */
  checkHorizonCursor?: () => Promise<{ latestLedger?: number }>;
  /** Overrides the position snapshot store for snapshot doctor checks; used by tests. */
  snapshotStore?: PositionSnapshotStore;
  logger?: KeeperLogger;
}

const DEFAULT_MIN_FEE_BALANCE_XLM = 1;
const DEFAULT_DOCTOR_RPC_TIMEOUT_MS = 10_000;
const DEFAULT_MIN_WEBHOOK_SECRET_LENGTH = 16;
const CANDIDATE_ADAPTER_ENV_PATTERN = /^MERIDIAN_ADAPTER_(.+)_ID$/;

function isValidContractId(id: string): boolean {
  if (typeof StrKey?.isValidContract === "function") {
    return StrKey.isValidContract(id);
  }
  return /^C[A-Z2-7]{55}$/.test(id);
}

function collectSecrets(
  env: Record<string, string | undefined>,
  extra?: string
): string[] {
  const candidates = [
    extra,
    env.MERIDIAN_MIGRATION_KEEPER_SECRET_KEY,
    env.MERIDIAN_KEEPER_SECRET_KEY,
    env.KEEPER_SECRET_KEY,
    env.MERIDIAN_ALERT_WEBHOOK_URL,
    env.MERIDIAN_ALERT_WEBHOOK_SECRET,
    env.UPSTASH_REDIS_REST_TOKEN,
    env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN,
    env.CRON_SECRET,
  ];
  const unique = new Set<string>();
  for (const item of candidates) {
    const trimmed = item?.trim();
    if (trimmed && trimmed.length > 0) {
      unique.add(trimmed);
    }
  }
  // Longer secrets first so substrings don't partially redact a longer secret.
  return [...unique].sort((a, b) => b.length - a.length);
}

function scrubSecret(text: string, secrets?: string | string[]): string {
  let sanitized = text;
  const list = typeof secrets === "string" ? [secrets] : (secrets ?? []);
  for (const secret of list) {
    if (secret && secret.length > 0) {
      sanitized = sanitized.split(secret).join("[REDACTED]");
    }
  }
  // Redact anything shaped like a Stellar Ed25519 secret seed (S + 55 base32 chars)
  // and any Bearer tokens.
  return sanitized
    .replace(/\bS[A-Z2-7]{55}\b/g, "[REDACTED]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [REDACTED]");
}

function sanitizeValue(value: unknown, secrets: string[]): unknown {
  if (typeof value === "string") {
    return scrubSecret(value, secrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, secrets));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitizeValue(v, secrets);
    }
    return out;
  }
  return value;
}

function sanitizeCheck(
  check: KeeperDoctorCheck,
  secrets: string[]
): KeeperDoctorCheck {
  return {
    id: check.id,
    status: check.status,
    summary: scrubSecret(check.summary, secrets),
    ...(check.remediation !== undefined && {
      remediation: scrubSecret(check.remediation, secrets),
    }),
    ...(check.details !== undefined && {
      details: sanitizeValue(check.details, secrets) as Record<string, unknown>,
    }),
  };
}

function resolveUpstashCredentials(env: Record<string, string | undefined>): {
  url?: string;
  token?: string;
  configured: boolean;
} {
  const url = (
    env.UPSTASH_REDIS_REST_URL ?? env.UPSTASH_REDIS_REST_KV_REST_API_URL
  )?.trim();
  const token = (
    env.UPSTASH_REDIS_REST_TOKEN ?? env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN
  )?.trim();
  return {
    ...(url && { url }),
    ...(token && { token }),
    configured: Boolean(url && token),
  };
}

function parseMinFeeBalanceXlm(
  env: Record<string, string | undefined>,
  explicit?: number
): number {
  if (explicit !== undefined) return explicit;
  const raw = env.MERIDIAN_KEEPER_MIN_XLM_BALANCE?.trim();
  if (!raw) return DEFAULT_MIN_FEE_BALANCE_XLM;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_MIN_FEE_BALANCE_XLM;
  }
  return parsed;
}

function defaultLoadFeeBalanceXlm(
  network: StellarNetwork,
  timeoutMs: number
): (publicKey: string) => Promise<number | null> {
  return async (publicKey: string) => {
    const horizon: Horizon.Server = buildHorizonServer(network);
    try {
      const account = await withRaceTimeout(
        () => horizon.loadAccount(publicKey),
        timeoutMs,
        "Horizon"
      );
      const native = account.balances.find((b) => b.asset_type === "native");
      if (!native || typeof native.balance !== "string") return 0;
      const parsed = Number(native.balance);
      return Number.isFinite(parsed) ? parsed : 0;
    } catch (err) {
      const status =
        typeof err === "object" &&
        err !== null &&
        "response" in err &&
        typeof (err as { response?: { status?: unknown } }).response?.status ===
          "number"
          ? (err as { response: { status: number } }).response.status
          : undefined;
      if (status === 404) return null;
      throw err;
    }
  };
}

function checkSignerDerivation(
  keeper: KeeperDoctorTarget,
  secretKey: string | undefined
): { check: KeeperDoctorCheck; publicKey?: string } {
  const envVar =
    keeper === "migration"
      ? "MERIDIAN_MIGRATION_KEEPER_SECRET_KEY"
      : "MERIDIAN_KEEPER_SECRET_KEY";
  const trimmed = secretKey?.trim();
  if (!trimmed) {
    return {
      check: {
        id: "signer_derivation",
        status: "fail",
        summary: `Signer secret key (${envVar}) is not configured`,
        remediation: `Set ${envVar} to a valid Stellar Ed25519 secret key (starts with S, 56 characters).`,
      },
    };
  }
  try {
    const keypair = Keypair.fromSecret(trimmed);
    const publicKey = keypair.publicKey();
    if (!publicKey || !publicKey.startsWith("G")) {
      return {
        check: {
          id: "signer_derivation",
          status: "fail",
          summary: `Derived signer public key from ${envVar} is invalid`,
          remediation: `Replace ${envVar} with a valid Stellar Ed25519 secret key.`,
        },
      };
    }
    return {
      publicKey,
      check: {
        id: "signer_derivation",
        status: "pass",
        summary: "Derived signer public key from configured secret key",
        details: { publicKey },
      },
    };
  } catch {
    return {
      check: {
        id: "signer_derivation",
        status: "fail",
        summary: `Failed to derive signer public key from ${envVar}`,
        remediation: `Replace ${envVar} with a valid Stellar Ed25519 secret key (starts with S, 56 characters).`,
      },
    };
  }
}

async function checkRpcReachability(
  server: KeeperDoctorRpcServer,
  network: StellarNetwork,
  rpcTimeoutMs: number,
  secretKey?: string
): Promise<KeeperDoctorCheck> {
  try {
    if (typeof server.getHealth === "function") {
      const health = await withRaceTimeout(
        () => server.getHealth!(),
        rpcTimeoutMs,
        "Soroban RPC"
      );
      if (
        health &&
        health.status &&
        health.status.toLowerCase() !== "healthy"
      ) {
        return {
          id: "rpc_reachability",
          status: "fail",
          summary: `Soroban RPC reported unhealthy status: ${health.status}`,
          remediation:
            "Check the configured Soroban RPC endpoint health or switch to a healthy RPC provider.",
          details: {
            network: network.network,
            rpcStatus: health.status,
          },
        };
      }
      return {
        id: "rpc_reachability",
        status: "pass",
        summary: "Soroban RPC is reachable and healthy",
        details: {
          network: network.network,
          ...(health?.latestLedger !== undefined && {
            latestLedger: health.latestLedger,
          }),
        },
      };
    }

    if (typeof server.getLatestLedger === "function") {
      const ledger = await withRaceTimeout(
        () => server.getLatestLedger!(),
        rpcTimeoutMs,
        "Soroban RPC"
      );
      return {
        id: "rpc_reachability",
        status: "pass",
        summary: "Soroban RPC is reachable",
        details: {
          network: network.network,
          ...(ledger?.sequence !== undefined && {
            latestLedger: ledger.sequence,
          }),
        },
      };
    }

    return {
      id: "rpc_reachability",
      status: "fail",
      summary: "Soroban RPC client does not expose a health or ledger check",
      remediation:
        "Ensure getRpcServer returns a Soroban RPC client with getHealth() or getLatestLedger().",
    };
  } catch (err) {
    return {
      id: "rpc_reachability",
      status: "fail",
      summary: "Soroban RPC is unreachable",
      remediation:
        "Verify network connectivity, Soroban RPC endpoint availability, and MERIDIAN_KEEPER_RPC_TIMEOUT_MS.",
      details: {
        network: network.network,
        error: scrubSecret(redactedErrorMessage(err), secretKey),
      },
    };
  }
}

async function checkVaultAdminMatch(options: {
  keeper: KeeperDoctorTarget;
  signerPublicKey?: string | undefined;
  rpcHealthy: boolean;
  network: StellarNetwork;
  pools: Record<string, KnownPoolMeta>;
  server: KeeperDoctorRpcServer;
  simulate: typeof simulateView;
  secretKey?: string | undefined;
}): Promise<KeeperDoctorCheck> {
  if (options.keeper === "accrual" || options.keeper === "ttl") {
    return {
      id: "vault_admin_match",
      status: "pass",
      summary: `${options.keeper === "ttl" ? "TTL" : "Accrual"} keeper is permissionless; vault admin match is not required`,
    };
  }

  if (!options.signerPublicKey || !options.rpcHealthy) {
    return {
      id: "vault_admin_match",
      status: "blocked",
      summary:
        "Cannot verify vault admin match until signer derivation and RPC reachability pass",
      remediation:
        "Resolve signer_derivation and rpc_reachability failures first, then re-run doctor.",
    };
  }

  const vaults = Object.values(options.pools).filter(
    (meta) => meta.protocol === "meridian" && meta.contractId
  );
  if (vaults.length === 0) {
    return {
      id: "vault_admin_match",
      status: "fail",
      summary: `No Meridian vaults are configured for ${options.network.network}`,
      remediation:
        "Verify KNOWN_POOLS includes at least one Meridian vault contractId for the target network.",
    };
  }

  const mismatched: Array<{
    vaultId: string;
    onChainAdmin: string;
    signerPublicKey: string;
  }> = [];
  const readErrors: Array<{ vaultId: string; error: string }> = [];

  for (const vault of vaults) {
    const vaultContractId = vault.contractId as string;
    try {
      const admin = expectString(
        await options.simulate(
          options.server as never,
          vaultContractId,
          options.network.passphrase,
          "get_admin"
        ),
        "get_admin",
        vaultContractId
      );
      if (admin !== options.signerPublicKey) {
        mismatched.push({
          vaultId: vault.id,
          onChainAdmin: admin,
          signerPublicKey: options.signerPublicKey,
        });
      }
    } catch (err) {
      readErrors.push({
        vaultId: vault.id,
        error: scrubSecret(redactedErrorMessage(err), options.secretKey),
      });
    }
  }

  if (readErrors.length > 0) {
    return {
      id: "vault_admin_match",
      status: "fail",
      summary: `Failed to read on-chain admin for ${readErrors.length} vault(s)`,
      remediation:
        "Verify vault contract addresses and Soroban RPC connectivity, then re-run doctor.",
      details: { readErrors },
    };
  }

  if (mismatched.length > 0) {
    return {
      id: "vault_admin_match",
      status: "fail",
      summary: `Signer public key does not match on-chain admin for ${mismatched.length} vault(s)`,
      remediation:
        "Configure MERIDIAN_MIGRATION_KEEPER_SECRET_KEY for the vault admin account, or transfer vault admin authority to this signer.",
      details: { mismatched },
    };
  }

  return {
    id: "vault_admin_match",
    status: "pass",
    summary: `Signer matches on-chain admin for all ${vaults.length} configured vault(s)`,
    details: { checkedVaults: vaults.length },
  };
}

async function checkStateStoreAccess(options: {
  keeper: KeeperDoctorTarget;
  network: StellarNetwork;
  env: Record<string, string | undefined>;
  stateStore?: KeeperStateStore | undefined;
  logger: KeeperLogger;
  secretKey?: string | undefined;
}): Promise<KeeperDoctorCheck> {
  let store: KeeperStateStore;
  try {
    store =
      options.stateStore ??
      loadKeeperStateStore(options.env, {
        keeper: options.keeper,
        requireShared: options.keeper === "migration",
        logger: options.logger,
      });
  } catch (err) {
    return {
      id: "state_store_access",
      status: "fail",
      summary: "Keeper state store is not configured",
      remediation:
        "Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN (or Upstash KV equivalents) for cross-invocation deduplication.",
      details: {
        error: scrubSecret(redactedErrorMessage(err), options.secretKey),
      },
    };
  }

  const probeKey = submissionStateKey(
    options.keeper,
    options.network.network,
    "__doctor_probe__"
  );
  try {
    await store.get(probeKey);
    return {
      id: "state_store_access",
      status: "pass",
      summary: "Keeper state store is accessible",
    };
  } catch (err) {
    return {
      id: "state_store_access",
      status: "fail",
      summary: "Keeper state store read probe failed",
      remediation:
        "Verify UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN, and network access to the state store.",
      details: {
        error: scrubSecret(redactedErrorMessage(err), options.secretKey),
      },
    };
  }
}

async function checkFeeBalance(options: {
  signerPublicKey?: string | undefined;
  minFeeBalanceXlm: number;
  loadFeeBalanceXlm: (publicKey: string) => Promise<number | null>;
  secretKey?: string | undefined;
}): Promise<KeeperDoctorCheck> {
  if (!options.signerPublicKey) {
    return {
      id: "fee_balance",
      status: "blocked",
      summary: "Cannot check signer fee balance until signer derivation passes",
      remediation: "Resolve signer_derivation first, then re-run doctor.",
    };
  }

  try {
    const balanceXlm = await options.loadFeeBalanceXlm(options.signerPublicKey);
    if (balanceXlm === null) {
      return {
        id: "fee_balance",
        status: "fail",
        summary: "Signer account does not exist on-chain",
        remediation: `Fund signer account ${options.signerPublicKey} with at least ${options.minFeeBalanceXlm} XLM before running the keeper.`,
        details: {
          publicKey: options.signerPublicKey,
          minFeeBalanceXlm: options.minFeeBalanceXlm,
        },
      };
    }

    if (!Number.isFinite(balanceXlm) || balanceXlm < options.minFeeBalanceXlm) {
      return {
        id: "fee_balance",
        status: "fail",
        summary: `Signer XLM balance (${balanceXlm}) is below minimum threshold (${options.minFeeBalanceXlm} XLM)`,
        remediation: `Top up signer account ${options.signerPublicKey} with additional XLM to cover Soroban transaction fees.`,
        details: {
          publicKey: options.signerPublicKey,
          balanceXlm,
          minFeeBalanceXlm: options.minFeeBalanceXlm,
        },
      };
    }

    return {
      id: "fee_balance",
      status: "pass",
      summary: `Signer XLM balance (${balanceXlm} XLM) meets minimum threshold (${options.minFeeBalanceXlm} XLM)`,
      details: {
        publicKey: options.signerPublicKey,
        balanceXlm,
        minFeeBalanceXlm: options.minFeeBalanceXlm,
      },
    };
  } catch (err) {
    return {
      id: "fee_balance",
      status: "fail",
      summary: "Failed to check signer XLM fee balance",
      remediation:
        "Verify Horizon connectivity for the target network and retry.",
      details: {
        publicKey: options.signerPublicKey,
        error: scrubSecret(redactedErrorMessage(err), options.secretKey),
      },
    };
  }
}

function checkStrategyConfiguration(options: {
  keeper: KeeperDoctorTarget;
  env: Record<string, string | undefined>;
  strategyConfig?: KeeperDoctorStrategyConfig | undefined;
  secretKey?: string | undefined;
}): KeeperDoctorCheck {
  const issues: string[] = [];

  try {
    const maxAttempts =
      options.strategyConfig?.maxAttempts ??
      parsePositiveInt(
        options.env.MERIDIAN_KEEPER_MAX_ATTEMPTS,
        3,
        "MERIDIAN_KEEPER_MAX_ATTEMPTS"
      );
    const baseDelayMs =
      options.strategyConfig?.baseDelayMs ??
      parsePositiveInt(
        options.env.MERIDIAN_KEEPER_RETRY_BASE_DELAY_MS,
        1_000,
        "MERIDIAN_KEEPER_RETRY_BASE_DELAY_MS"
      );
    const rpcTimeoutMs =
      options.strategyConfig?.rpcTimeoutMs ??
      parsePositiveInt(
        options.env.MERIDIAN_KEEPER_RPC_TIMEOUT_MS,
        DEFAULT_DOCTOR_RPC_TIMEOUT_MS,
        "MERIDIAN_KEEPER_RPC_TIMEOUT_MS"
      );
    const submissionTtlMs =
      options.strategyConfig?.submissionTtlMs ??
      parseSubmissionTtlMs(options.env);

    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
      issues.push("maxAttempts must be a positive integer");
    }
    if (!Number.isInteger(baseDelayMs) || baseDelayMs < 1) {
      issues.push("baseDelayMs must be a positive integer");
    }
    if (!Number.isInteger(rpcTimeoutMs) || rpcTimeoutMs < 1) {
      issues.push("rpcTimeoutMs must be a positive integer");
    }
    if (
      !Number.isInteger(submissionTtlMs) ||
      submissionTtlMs < TX_VALIDITY_WINDOW_MS
    ) {
      issues.push(`submissionTtlMs must be at least ${TX_VALIDITY_WINDOW_MS}`);
    }

    if (options.keeper === "migration") {
      const maxSlippageBps =
        options.strategyConfig?.maxSlippageBps ??
        parseNonNegativeInt(
          options.env.MERIDIAN_MIGRATION_MAX_SLIPPAGE_BPS,
          MIGRATION_DEFAULT_SLIPPAGE_BPS,
          "MERIDIAN_MIGRATION_MAX_SLIPPAGE_BPS"
        );
      if (
        !Number.isInteger(maxSlippageBps) ||
        maxSlippageBps < 0 ||
        maxSlippageBps > MAX_ADMIN_SLIPPAGE_BPS
      ) {
        issues.push(
          `maxSlippageBps must be between 0 and ${MAX_ADMIN_SLIPPAGE_BPS}`
        );
      }

      const minImprovementBps =
        options.strategyConfig?.minImprovementBps ??
        parseNonNegativeInt(
          options.env.MERIDIAN_MIGRATION_MIN_IMPROVEMENT_BPS,
          50,
          "MERIDIAN_MIGRATION_MIN_IMPROVEMENT_BPS"
        );
      if (!Number.isInteger(minImprovementBps) || minImprovementBps < 0) {
        issues.push("minImprovementBps must be a non-negative integer");
      }

      let candidateAdapters = options.strategyConfig?.candidateAdapters;
      if (!candidateAdapters) {
        candidateAdapters = {};
        const seenByProtocol: Record<string, string> = {};
        for (const [key, value] of Object.entries(options.env)) {
          const match = CANDIDATE_ADAPTER_ENV_PATTERN.exec(key);
          const protocol = match?.[1];
          const trimmed = value?.trim();
          if (!protocol || !trimmed) continue;
          const lower = protocol.toLowerCase();
          if (seenByProtocol[lower] && seenByProtocol[lower] !== key) {
            issues.push(
              `duplicate candidate adapter env vars for protocol "${lower}"`
            );
            continue;
          }
          seenByProtocol[lower] = key;
          candidateAdapters[lower] = trimmed;
        }
      }

      const entries = Object.entries(candidateAdapters);
      if (entries.length === 0) {
        issues.push(
          "no candidate adapters configured (set at least one MERIDIAN_ADAPTER_<PROTOCOL>_ID)"
        );
      } else {
        for (const [protocol, adapterId] of entries) {
          if (!isValidContractId(adapterId)) {
            issues.push(
              `candidate adapter for protocol "${protocol}" is not a valid Stellar contract ID`
            );
          }
        }
      }

      if (issues.length === 0) {
        return {
          id: "strategy_configuration",
          status: "pass",
          summary: "Migration strategy configuration is valid",
          details: {
            candidateAdapterCount: entries.length,
            minImprovementBps,
            maxSlippageBps,
            submissionTtlMs,
          },
        };
      }
    } else if (issues.length === 0) {
      return {
        id: "strategy_configuration",
        status: "pass",
        summary: `${options.keeper === "ttl" ? "TTL" : "Accrual"} keeper configuration is valid`,
        details: {
          maxAttempts,
          baseDelayMs,
          rpcTimeoutMs,
          submissionTtlMs,
        },
      };
    }
  } catch (err) {
    issues.push(scrubSecret(redactedErrorMessage(err), options.secretKey));
  }

  return {
    id: "strategy_configuration",
    status: "fail",
    summary: `Invalid strategy configuration: ${issues.join("; ")}`,
    remediation:
      options.keeper === "migration"
        ? "Review MERIDIAN_ADAPTER_<PROTOCOL>_ID, MERIDIAN_MIGRATION_MAX_SLIPPAGE_BPS, MERIDIAN_MIGRATION_MIN_IMPROVEMENT_BPS, and MERIDIAN_KEEPER_SUBMISSION_TTL_MS."
        : "Review MERIDIAN_KEEPER_MAX_ATTEMPTS, MERIDIAN_KEEPER_RETRY_BASE_DELAY_MS, MERIDIAN_KEEPER_RPC_TIMEOUT_MS, and MERIDIAN_KEEPER_SUBMISSION_TTL_MS.",
    details: { issues },
  };
}

function finalizeReport(
  keeper: KeeperDoctorTarget,
  network: StellarNetwork,
  checkedAt: string,
  rawChecks: KeeperDoctorCheck[],
  secrets: string[],
  extra: { signerPublicKey?: string; trackedUsers?: number } = {}
): KeeperDoctorReport {
  const checks = rawChecks.map((c) => sanitizeCheck(c, secrets));
  const hasFail = checks.some((c) => c.status === "fail");
  const hasBlocked = checks.some((c) => c.status === "blocked");
  const status: KeeperDoctorOverallStatus = hasFail
    ? "fail"
    : hasBlocked
      ? "blocked"
      : "pass";
  const ok = status === "pass";

  const blockedReasons = checks
    .filter((c) => c.status !== "pass")
    .map((c) =>
      c.remediation
        ? `${c.id}: ${c.summary} (${c.remediation})`
        : `${c.id}: ${c.summary}`
    );

  return {
    keeper,
    network: network.network,
    checkedAt,
    status,
    ok,
    ...(extra.signerPublicKey && { signerPublicKey: extra.signerPublicKey }),
    ...(extra.trackedUsers !== undefined && {
      trackedUsers: extra.trackedUsers,
    }),
    checks,
    blockedReasons,
  };
}

function checkAlertWebhookUrl(env: Record<string, string | undefined>): {
  check: KeeperDoctorCheck;
  webhookUrl?: string;
} {
  const raw = env.MERIDIAN_ALERT_WEBHOOK_URL?.trim();
  if (!raw) {
    return {
      check: {
        id: "webhook_url",
        status: "blocked",
        summary:
          "Alert webhook URL (MERIDIAN_ALERT_WEBHOOK_URL) is not configured",
        remediation:
          "Set MERIDIAN_ALERT_WEBHOOK_URL to a valid https:// webhook URL.",
      },
    };
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" || !parsed.hostname) {
      return {
        check: {
          id: "webhook_url",
          status: "fail",
          summary:
            "Alert webhook URL (MERIDIAN_ALERT_WEBHOOK_URL) must use https://",
          remediation:
            "Update MERIDIAN_ALERT_WEBHOOK_URL to a valid https:// webhook URL.",
        },
      };
    }
    return {
      webhookUrl: raw,
      check: {
        id: "webhook_url",
        status: "pass",
        summary: "Alert webhook URL is a valid https endpoint",
        details: { host: parsed.host },
      },
    };
  } catch {
    return {
      check: {
        id: "webhook_url",
        status: "fail",
        summary:
          "Alert webhook URL (MERIDIAN_ALERT_WEBHOOK_URL) is not a valid URL",
        remediation:
          "Set MERIDIAN_ALERT_WEBHOOK_URL to a valid https:// webhook URL.",
      },
    };
  }
}

function checkAlertSigningSecret(
  env: Record<string, string | undefined>,
  minLength: number,
  webhookUrlConfigured: boolean
): { check: KeeperDoctorCheck; secret?: string } {
  const secret = env.MERIDIAN_ALERT_WEBHOOK_SECRET?.trim();
  if (!secret) {
    if (!webhookUrlConfigured) {
      return {
        check: {
          id: "webhook_signing_secret",
          status: "blocked",
          summary:
            "Alert webhook signing secret (MERIDIAN_ALERT_WEBHOOK_SECRET) is not configured",
          remediation: `Set MERIDIAN_ALERT_WEBHOOK_SECRET to a secret of at least ${minLength} characters.`,
        },
      };
    }
    return {
      check: {
        id: "webhook_signing_secret",
        status: "fail",
        summary:
          "Alert webhook signing secret (MERIDIAN_ALERT_WEBHOOK_SECRET) is not configured",
        remediation: `Set MERIDIAN_ALERT_WEBHOOK_SECRET to a secret of at least ${minLength} characters.`,
      },
    };
  }
  if (secret.length < minLength) {
    return {
      check: {
        id: "webhook_signing_secret",
        status: "fail",
        summary: `Alert webhook signing secret is shorter than the ${minLength}-character minimum`,
        remediation: `Replace MERIDIAN_ALERT_WEBHOOK_SECRET with a random secret of at least ${minLength} characters.`,
        details: { minLength },
      },
    };
  }
  return {
    secret,
    check: {
      id: "webhook_signing_secret",
      status: "pass",
      summary: "Alert webhook signing secret meets minimum length requirements",
      details: { minLength },
    },
  };
}

async function checkAlertStateStoreProbe(options: {
  env: Record<string, string | undefined>;
  network: StellarNetwork;
  rpcTimeoutMs: number;
  fetchImpl?: typeof fetch | undefined;
  probeAlertStateStore?: (() => Promise<void>) | undefined;
  secrets: string[];
}): Promise<KeeperDoctorCheck> {
  if (options.probeAlertStateStore) {
    try {
      await withRaceTimeout(
        () => options.probeAlertStateStore!(),
        options.rpcTimeoutMs,
        "Alert state store"
      );
      return {
        id: "alert_state_store",
        status: "pass",
        summary: "Alert state store passed set, get, and delete probe",
      };
    } catch (err) {
      return {
        id: "alert_state_store",
        status: "fail",
        summary: "Alert state store probe failed",
        remediation:
          "Verify UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN, and connectivity to the alert state store.",
        details: {
          error: scrubSecret(redactedErrorMessage(err), options.secrets),
        },
      };
    }
  }

  const upstash = resolveUpstashCredentials(options.env);
  if (!upstash.configured) {
    return {
      id: "alert_state_store",
      status: "fail",
      summary: "Alert state store (Upstash Redis) is not configured",
      remediation:
        "Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN (or Upstash KV equivalents) for alert cursor and dedupe persistence.",
    };
  }

  try {
    await probeUpstashAlertStateStore({
      url: upstash.url!,
      token: upstash.token!,
      network: options.network.network,
      ...(options.fetchImpl && { fetchImpl: options.fetchImpl }),
      timeoutMs: options.rpcTimeoutMs,
    });
    return {
      id: "alert_state_store",
      status: "pass",
      summary: "Alert state store passed set, get, and delete probe",
    };
  } catch (err) {
    return {
      id: "alert_state_store",
      status: "fail",
      summary: "Alert state store set/get/delete probe failed",
      remediation:
        "Verify UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN, and connectivity to Upstash Redis.",
      details: {
        error: scrubSecret(redactedErrorMessage(err), options.secrets),
      },
    };
  }
}

async function checkHorizonCursorRead(options: {
  network: StellarNetwork;
  rpcTimeoutMs: number;
  checkHorizonCursor?: (() => Promise<{ latestLedger?: number }>) | undefined;
  secrets: string[];
}): Promise<KeeperDoctorCheck> {
  try {
    const result = options.checkHorizonCursor
      ? await withRaceTimeout(
          () => options.checkHorizonCursor!(),
          options.rpcTimeoutMs,
          "Horizon"
        )
      : await withRaceTimeout(
          async () => {
            const horizon: Horizon.Server = buildHorizonServer(options.network);
            const page = await horizon.ledgers().order("desc").limit(1).call();
            const first = page.records?.[0] as
              { sequence?: number } | undefined;
            return {
              ...(typeof first?.sequence === "number" && {
                latestLedger: first.sequence,
              }),
            };
          },
          options.rpcTimeoutMs,
          "Horizon"
        );
    return {
      id: "horizon_cursor_read",
      status: "pass",
      summary: "Horizon cursor window read succeeded",
      details: {
        network: options.network.network,
        ...(result.latestLedger !== undefined && {
          latestLedger: result.latestLedger,
        }),
      },
    };
  } catch (err) {
    return {
      id: "horizon_cursor_read",
      status: "fail",
      summary: "Horizon cursor window read failed",
      remediation:
        "Verify Horizon connectivity for the target network and MERIDIAN_KEEPER_RPC_TIMEOUT_MS.",
      details: {
        network: options.network.network,
        error: scrubSecret(redactedErrorMessage(err), options.secrets),
      },
    };
  }
}

async function checkAlertWebhookProbe(options: {
  webhookUrl?: string | undefined;
  webhookSecret?: string | undefined;
  rpcTimeoutMs: number;
  fetchImpl: typeof fetch;
  secrets: string[];
}): Promise<KeeperDoctorCheck> {
  if (!options.webhookUrl) {
    return {
      id: "webhook_probe",
      status: "blocked",
      summary: "Cannot send test webhook until webhook_url passes",
      remediation:
        "Configure a valid https:// MERIDIAN_ALERT_WEBHOOK_URL first.",
    };
  }
  const message = "[meridian] keeper doctor webhook probe";
  const body = JSON.stringify({ text: message, content: message });
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (options.webhookSecret) {
    const {
      ALERT_WEBHOOK_DELIVERY_HEADER,
      ALERT_WEBHOOK_SIGNATURE_HEADER,
      ALERT_WEBHOOK_TIMESTAMP_HEADER,
      createAlertWebhookSignature,
    } = await import("./alert-keeper");
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const deliveryId =
      typeof globalThis !== "undefined" && globalThis.crypto?.randomUUID
        ? globalThis.crypto.randomUUID()
        : `doctor-${Date.now()}`;
    headers[ALERT_WEBHOOK_SIGNATURE_HEADER] = createAlertWebhookSignature(
      timestamp,
      deliveryId,
      body,
      options.webhookSecret
    );
    headers[ALERT_WEBHOOK_TIMESTAMP_HEADER] = timestamp;
    headers[ALERT_WEBHOOK_DELIVERY_HEADER] = deliveryId;
  }
  try {
    const response = await withRaceTimeout(
      () =>
        options.fetchImpl(options.webhookUrl!, {
          method: "POST",
          headers,
          body,
          signal: AbortSignal.timeout(options.rpcTimeoutMs),
        }),
      options.rpcTimeoutMs,
      "alert webhook"
    );
    if (!response.ok) {
      return {
        id: "webhook_probe",
        status: "fail",
        summary: `Test webhook probe failed with HTTP ${response.status}`,
        remediation:
          "Verify the alert webhook endpoint accepts signed Meridian POST payloads and returns 2xx.",
        details: { httpStatus: response.status },
      };
    }
    return {
      id: "webhook_probe",
      status: "pass",
      summary: "Test webhook probe succeeded",
      details: { httpStatus: response.status },
    };
  } catch (err) {
    return {
      id: "webhook_probe",
      status: "fail",
      summary: "Test webhook probe failed",
      remediation:
        "Verify network reachability to MERIDIAN_ALERT_WEBHOOK_URL and retry.",
      details: {
        error: scrubSecret(redactedErrorMessage(err), options.secrets),
      },
    };
  }
}

async function checkSnapshotRpcLatestLedger(
  server: KeeperDoctorRpcServer,
  network: StellarNetwork,
  rpcTimeoutMs: number,
  secrets: string[]
): Promise<KeeperDoctorCheck> {
  try {
    if (typeof server.getLatestLedger === "function") {
      const ledger = await withRaceTimeout(
        () => server.getLatestLedger!(),
        rpcTimeoutMs,
        "Soroban RPC"
      );
      if (typeof ledger?.sequence !== "number") {
        return {
          id: "rpc_reachability",
          status: "fail",
          summary: "Soroban RPC returned no latest ledger sequence",
          remediation:
            "Verify the configured Soroban RPC endpoint supports getLatestLedger().",
          details: { network: network.network },
        };
      }
      return {
        id: "rpc_reachability",
        status: "pass",
        summary: "Soroban RPC latest ledger read succeeded",
        details: {
          network: network.network,
          latestLedger: ledger.sequence,
        },
      };
    }
    return checkRpcReachability(server, network, rpcTimeoutMs, secrets[0]);
  } catch (err) {
    return {
      id: "rpc_reachability",
      status: "fail",
      summary: "Soroban RPC latest ledger read failed",
      remediation:
        "Verify network connectivity, Soroban RPC endpoint availability, and MERIDIAN_KEEPER_RPC_TIMEOUT_MS.",
      details: {
        network: network.network,
        error: scrubSecret(redactedErrorMessage(err), secrets),
      },
    };
  }
}

/**
 * Runs all preflight checks for a Meridian keeper and returns a structured
 * report with pass/fail/blocked statuses and remediation hints.
 *
 * Never logs or returns secret material.
 */
export async function runKeeperDoctor(
  options: KeeperDoctorOptions = {}
): Promise<KeeperDoctorReport> {
  const keeper: KeeperDoctorTarget = options.keeper ?? "migration";
  const env = options.env ?? process.env;
  const network = options.network ?? APP_NETWORK;
  const logger = options.logger ?? consoleLogger;
  const checkedAt = new Date().toISOString();

  const rawSecretKey =
    options.secretKey ??
    (keeper === "migration"
      ? env.MERIDIAN_MIGRATION_KEEPER_SECRET_KEY
      : env.MERIDIAN_KEEPER_SECRET_KEY?.trim() || env.KEEPER_SECRET_KEY);
  const secrets = collectSecrets(env, rawSecretKey);

  const rpcTimeoutMs =
    options.rpcTimeoutMs ??
    options.strategyConfig?.rpcTimeoutMs ??
    DEFAULT_DOCTOR_RPC_TIMEOUT_MS;

  if (keeper === "alert") {
    const minSecretLength =
      options.minWebhookSecretLength ?? DEFAULT_MIN_WEBHOOK_SECRET_LENGTH;
    const urlResult = checkAlertWebhookUrl(env);
    const secretResult = checkAlertSigningSecret(
      env,
      minSecretLength,
      Boolean(env.MERIDIAN_ALERT_WEBHOOK_URL?.trim())
    );
    const [stateStoreCheck, horizonCheck] = await Promise.all([
      checkAlertStateStoreProbe({
        env,
        network,
        rpcTimeoutMs,
        fetchImpl: options.fetchImpl,
        probeAlertStateStore: options.probeAlertStateStore,
        secrets,
      }),
      checkHorizonCursorRead({
        network,
        rpcTimeoutMs,
        checkHorizonCursor: options.checkHorizonCursor,
        secrets,
      }),
    ]);

    const checks: KeeperDoctorCheck[] = [
      urlResult.check,
      secretResult.check,
      stateStoreCheck,
      horizonCheck,
    ];

    if (options.probeWebhook) {
      const probeCheck = await checkAlertWebhookProbe({
        webhookUrl: urlResult.webhookUrl,
        webhookSecret: secretResult.secret,
        rpcTimeoutMs,
        fetchImpl: options.fetchImpl ?? fetch,
        secrets,
      });
      checks.push(probeCheck);
    }

    return finalizeReport(keeper, network, checkedAt, checks, secrets);
  }

  if (keeper === "snapshot") {
    const upstash = resolveUpstashCredentials(env);
    const upstashCheck: KeeperDoctorCheck = upstash.configured
      ? {
          id: "upstash_configuration",
          status: "pass",
          summary: "Upstash Redis is configured for position snapshots",
        }
      : {
          id: "upstash_configuration",
          status: "fail",
          summary: "Upstash Redis is not configured for position snapshots",
          remediation:
            "Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN (or Upstash KV equivalents).",
        };

    const server: KeeperDoctorRpcServer =
      options.server ?? createPooledRpcServer(network, rpcTimeoutMs);

    let trackedUsers: number | undefined;
    const snapshotStoreCheckPromise = (async (): Promise<KeeperDoctorCheck> => {
      const store =
        options.snapshotStore ??
        (upstash.configured
          ? createUpstashPositionSnapshotStore({
              url: upstash.url!,
              token: upstash.token!,
              ...(options.fetchImpl && { fetchImpl: options.fetchImpl }),
              timeoutMs: rpcTimeoutMs,
            })
          : undefined);
      if (!store) {
        return {
          id: "snapshot_store_access",
          status: "blocked",
          summary:
            "Cannot query tracked users until Upstash Redis is configured",
          remediation:
            "Resolve upstash_configuration first, then re-run doctor.",
        };
      }
      try {
        const count = await withRaceTimeout(
          () => store.countTracked(trackedUsersKey(network.network)),
          rpcTimeoutMs,
          "Position snapshot store"
        );
        trackedUsers = count;
        return {
          id: "snapshot_store_access",
          status: "pass",
          summary: `Position snapshot store is accessible (${count} tracked user(s))`,
          details: { trackedUsers: count },
        };
      } catch (err) {
        return {
          id: "snapshot_store_access",
          status: "fail",
          summary: "Position snapshot store countTracked probe failed",
          remediation:
            "Verify UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN, and connectivity to Upstash Redis.",
          details: {
            error: scrubSecret(redactedErrorMessage(err), secrets),
          },
        };
      }
    })();

    const [snapshotStoreCheck, rpcCheck] = await Promise.all([
      snapshotStoreCheckPromise,
      checkSnapshotRpcLatestLedger(server, network, rpcTimeoutMs, secrets),
    ]);

    return finalizeReport(
      keeper,
      network,
      checkedAt,
      [upstashCheck, snapshotStoreCheck, rpcCheck],
      secrets,
      { ...(trackedUsers !== undefined && { trackedUsers }) }
    );
  }

  const server: KeeperDoctorRpcServer =
    options.server ?? createPooledRpcServer(network, rpcTimeoutMs);
  const simulate = options.simulate ?? simulateView;
  const networkKey = network.network === "mainnet" ? "mainnet" : "testnet";
  const pools = options.pools ?? KNOWN_POOLS[networkKey];
  const minFeeBalanceXlm = parseMinFeeBalanceXlm(env, options.minFeeBalanceXlm);
  const loadFeeBalanceXlm =
    options.loadFeeBalanceXlm ??
    defaultLoadFeeBalanceXlm(network, rpcTimeoutMs);

  const signerResult = checkSignerDerivation(keeper, rawSecretKey);
  const rpcCheck = await checkRpcReachability(
    server,
    network,
    rpcTimeoutMs,
    rawSecretKey
  );

  const [vaultAdminCheck, stateStoreCheck, feeBalanceCheck] = await Promise.all(
    [
      checkVaultAdminMatch({
        keeper,
        signerPublicKey: signerResult.publicKey,
        rpcHealthy: rpcCheck.status === "pass",
        network,
        pools,
        server,
        simulate,
        secretKey: rawSecretKey,
      }),
      checkStateStoreAccess({
        keeper,
        network,
        env,
        stateStore: options.stateStore,
        logger,
        secretKey: rawSecretKey,
      }),
      checkFeeBalance({
        signerPublicKey: signerResult.publicKey,
        minFeeBalanceXlm,
        loadFeeBalanceXlm,
        secretKey: rawSecretKey,
      }),
    ]
  );

  const strategyCheck = checkStrategyConfiguration({
    keeper,
    env,
    strategyConfig: options.strategyConfig,
    secretKey: rawSecretKey,
  });

  const checks: KeeperDoctorCheck[] = [
    signerResult.check,
    rpcCheck,
    vaultAdminCheck,
    stateStoreCheck,
    feeBalanceCheck,
    strategyCheck,
  ];

  return finalizeReport(keeper, network, checkedAt, checks, secrets, {
    ...(signerResult.publicKey && { signerPublicKey: signerResult.publicKey }),
  });
}
