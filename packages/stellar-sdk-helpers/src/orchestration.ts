import { Address, nativeToScVal } from "@stellar/stellar-sdk";
import { toBigInt } from "./internal";
import {
  simulateContractCall,
  simulateView,
  toStroops,
  type PrepareSorobanTxOptions,
  type PreparedSorobanTxWithResult,
} from "./tx";
import { sharesBurnedFromSimulation } from "./vault-events";
import {
  buildCoordinatorDepositTx,
  buildCoordinatorCancelMigrationTx,
  buildCoordinatorSetPausedTx,
  buildCoordinatorWithdrawAssetsTx,
  buildCoordinatorWithdrawTx,
  fetchCoordinatorPosition,
} from "./coordinator";
import type { StellarNetwork } from "./types";
import type { PositionInfo } from "./positions";
import { KNOWN_POOLS } from "./known-pools";
import { readServer } from "./rpc-pool";

/**
 * Look up the registry entry for `vaultId` on the given network. Throws if the
 * vault is unknown or its contract address is not yet configured.
 */
function resolveVaultEntry(vaultId: string, network: StellarNetwork) {
  const pools =
    network.network === "testnet" ? KNOWN_POOLS.testnet : KNOWN_POOLS.mainnet;
  const entry = Object.values(pools).find((p) => p.id === vaultId);
  if (!entry) {
    throw new Error(`Vault not found: ${vaultId}`);
  }
  if (entry.protocol !== "meridian") {
    throw new Error("Only Meridian vaults supported");
  }
  if (!entry.contractId) {
    throw new Error(`Vault not deployed: ${vaultId} has no contractId`);
  }
  return { ...entry, contractId: entry.contractId };
}

/**
 * Build an unsigned deposit transaction for the coordinator vault identified
 * by `vaultId`. All deposits route through the coordinator regardless of the
 * underlying protocol; the active adapter handles protocol-specific logic.
 * `minSharesOut` is the minimum mUSDC shares the caller is willing to receive;
 * the vault rejects the call with `SlippageExceeded` if minted shares fall below it.
 * Defaults to `"0"` (no slippage protection) when omitted.
 */
export async function buildDepositTx(
  vaultId: string,
  walletAddress: string,
  amount: string,
  network: StellarNetwork,
  minSharesOut: string = "0",
  options?: PrepareSorobanTxOptions
): Promise<PreparedSorobanTxWithResult> {
  const entry = resolveVaultEntry(vaultId, network);
  return buildCoordinatorDepositTx(
    { contractId: entry.contractId, network },
    walletAddress,
    toStroops(amount),
    toStroops(minSharesOut),
    options
  );
}

/**
 * Build an unsigned withdrawal transaction for the coordinator vault identified
 * by `vaultId`. `shares` is the mUSDC share count to burn. `minUsdcOut` is the
 * minimum USDC the caller is willing to receive; the vault rejects the call
 * with `MinAmountOutNotMet` if the redeemed amount falls below it. Defaults to
 * `"0"` (no slippage protection) when omitted.
 */
export async function buildWithdrawTx(
  vaultId: string,
  walletAddress: string,
  shares: string,
  network: StellarNetwork,
  minUsdcOut: string = "0",
  options?: PrepareSorobanTxOptions
): Promise<PreparedSorobanTxWithResult> {
  const entry = resolveVaultEntry(vaultId, network);
  return buildCoordinatorWithdrawTx(
    { contractId: entry.contractId, network },
    walletAddress,
    toStroops(shares),
    toStroops(minUsdcOut),
    options
  );
}

/**
 * Build an unsigned transaction that withdraws an exact USDC amount from the
 * coordinator vault identified by `vaultId`. `assets` is the net USDC the
 * caller receives; the vault burns however many mUSDC shares that takes, and
 * rejects the call with `MaxSharesExceeded` if it exceeds `maxSharesIn`.
 */
export async function buildWithdrawAssetsTx(
  vaultId: string,
  walletAddress: string,
  assets: string,
  maxSharesIn: string,
  network: StellarNetwork,
  options?: PrepareSorobanTxOptions
): Promise<PreparedSorobanTxWithResult> {
  const entry = resolveVaultEntry(vaultId, network);
  return buildCoordinatorWithdrawAssetsTx(
    { contractId: entry.contractId, network },
    walletAddress,
    toStroops(assets),
    toStroops(maxSharesIn),
    options
  );
}

/**
 * Build an unsigned transaction that pauses or unpauses the coordinator vault
 * identified by `vaultId`. `adminAddress` is the transaction source; the
 * vault only accepts the call when that account is its admin.
 */
export async function buildSetPausedTx(
  vaultId: string,
  adminAddress: string,
  paused: boolean,
  network: StellarNetwork
): Promise<{ xdr: string; fee: string }> {
  const entry = resolveVaultEntry(vaultId, network);
  return buildCoordinatorSetPausedTx(
    { contractId: entry.contractId, network },
    adminAddress,
    paused
  );
}

/**
 * Build an unsigned transaction that cancels the pending migration of the
 * coordinator vault identified by `vaultId`. `adminAddress` is the transaction
 * source; the vault only accepts the call when that account is its admin.
 */
export async function buildCancelMigrationTx(
  vaultId: string,
  adminAddress: string,
  network: StellarNetwork
): Promise<{ xdr: string; fee: string }> {
  const entry = resolveVaultEntry(vaultId, network);
  return buildCoordinatorCancelMigrationTx(
    { contractId: entry.contractId, network },
    adminAddress
  );
}

/**
 * Fetches all positions for `publicKey` across every registered coordinator
 * vault on the given network. Failures from a single vault are logged, reported
 * through `onVaultError`, and suppressed so partial results are still returned.
 * When every vault read fails there is no result to return, so the function
 * rejects with the last vault error.
 *
 * Because a failed read is indistinguishable from an empty position in the
 * returned list, pass `onVaultError` when the caller must tell the two apart
 * (for example before writing a snapshot that would otherwise record zero).
 */
export async function resolvePositions(
  publicKey: string,
  network: StellarNetwork,
  options: { onVaultError?: (error: unknown) => void } = {}
): Promise<PositionInfo[]> {
  const pools = Object.values(
    network.network === "testnet" ? KNOWN_POOLS.testnet : KNOWN_POOLS.mainnet
  ).filter(
    (p): p is typeof p & { contractId: string } =>
      p.protocol === "meridian" && Boolean(p.contractId)
  );

  const results = await Promise.allSettled(
    pools.map((p) =>
      fetchCoordinatorPosition(
        { contractId: p.contractId, network },
        p.id,
        publicKey
      )
    )
  );

  const positions: PositionInfo[] = [];
  let lastError: unknown;
  let failed = 0;
  for (const result of results) {
    if (result.status === "fulfilled") {
      positions.push(...result.value);
    } else {
      console.error("[positions] fetch failed:", result.reason);
      options.onVaultError?.(result.reason);
      lastError = result.reason;
      failed += 1;
    }
  }
  if (pools.length > 0 && failed === pools.length) {
    throw lastError;
  }
  return positions;
}

export interface TransactionQuote {
  action: "deposit" | "withdraw" | "withdraw_assets";
  expectedShares?: string;
  expectedAssets?: string;
  grossAssets: string | null;
  performanceFee: string | null;
  treasuryShares: string | null;
  availableLiquidity: string | null;
  depositCapHeadroom: string | null;
  maxWithdrawable: string | null;
  isLiquidityExceeded: boolean;
  /** The quote does not build a transaction, so the network fee is not known yet. */
  networkFee: string | null;
  ledger: number;
  recommendedMinimum: string;
  /**
   * `withdraw_assets` only: the most mUSDC shares worth burning, the quoted
   * shares plus slippage, rounded up and capped at the holder's balance.
   */
  recommendedMaximum?: string;
  slippageBps: number;
}

function recordValue(record: unknown, key: string): bigint {
  if (typeof record !== "object" || record === null || !(key in record)) {
    throw new Error(`Contract quote did not return ${key}`);
  }
  return toBigInt((record as Record<string, unknown>)[key]);
}

function i128(value: bigint) {
  return nativeToScVal(value, { type: "i128" });
}

export async function quoteVaultAction(options: {
  vaultId: string;
  walletAddress: string;
  action: "deposit" | "withdraw" | "withdraw_assets";
  amount?: string | undefined;
  shares?: string | undefined;
  assets?: string | undefined;
  network: StellarNetwork;
  slippageBps: number;
}): Promise<TransactionQuote> {
  if (
    !Number.isInteger(options.slippageBps) ||
    options.slippageBps < 0 ||
    options.slippageBps > 500
  ) {
    throw new Error("slippageBps must be between 0 and 500");
  }
  const entry = resolveVaultEntry(options.vaultId, options.network);
  const readOpts = { timeoutMs: 12_000 };

  if (options.action === "deposit") {
    if (!options.amount)
      throw new Error("amount is required for deposit quotes");
    const amount = toStroops(options.amount);
    const paused = Boolean(
      await readServer(
        options.network,
        (server) =>
          simulateView(
            server,
            entry.contractId,
            options.network.passphrase,
            "is_paused"
          ),
        readOpts
      )
    );
    if (paused) throw new Error("Deposits are currently paused");
    const result = await readServer(
      options.network,
      (server) =>
        simulateView(
          server,
          entry.contractId,
          options.network.passphrase,
          "preview_deposit",
          i128(amount)
        ),
      readOpts
    );
    const expected = toBigInt(result);
    const cap = toBigInt(
      await simulateView(
        server,
        entry.contractId,
        options.network.passphrase,
        "get_total_deposit_cap"
      )
    );
    const totalAssets = toBigInt(
      await simulateView(
        server,
        entry.contractId,
        options.network.passphrase,
        "get_total_assets"
      )
    );
    const recommended =
      (expected * BigInt(10_000 - options.slippageBps)) / 10_000n;
    const latest = await readServer(
      options.network,
      (server) => server.getLatestLedger(),
      readOpts
    );
    return {
      action: "deposit",
      expectedShares: formatStroops(expected),
      grossAssets: formatStroops(amount),
      performanceFee: "0",
      treasuryShares: "0",
      availableLiquidity: null,
      depositCapHeadroom:
        cap === 0n ? null : formatStroops(cap > totalAssets ? cap - totalAssets : 0n),
      maxWithdrawable: null,
      isLiquidityExceeded: false,
      networkFee: null,
      recommendedMinimum: formatStroops(recommended),
      slippageBps: options.slippageBps,
      ledger: latest.sequence,
    };
  }

  if (options.action === "withdraw_assets") {
    if (!options.assets)
      throw new Error("assets is required for withdraw_assets quotes");
    const assets = toStroops(options.assets);
    const holder = Address.fromString(options.walletAddress).toScVal();
    const balance = toBigInt(
      await readServer(
        options.network,
        (server) =>
          simulateView(
            server,
            entry.contractId,
            options.network.passphrase,
            "get_position",
            holder
          ),
        readOpts
      )
    );
    const positionPreview = await simulateView(
      server,
      entry.contractId,
      options.network.passphrase,
      "preview_withdraw",
      holder,
      i128(balance)
    );
    const positionLiquidity = recordValue(
      positionPreview,
      "available_liquidity"
    );
    const positionValue = recordValue(positionPreview, "gross_assets");
    const maxWithdrawable =
      positionValue < positionLiquidity ? positionValue : positionLiquidity;
    if (assets > positionLiquidity) {
      const latest = await server.getLatestLedger();
      return {
        action: "withdraw_assets",
        expectedAssets: undefined,
        grossAssets: null,
        performanceFee: null,
        treasuryShares: null,
        availableLiquidity: formatStroops(positionLiquidity),
        depositCapHeadroom: null,
        maxWithdrawable: formatStroops(maxWithdrawable),
        isLiquidityExceeded: true,
        networkFee: null,
        recommendedMinimum: formatStroops(assets > 0n ? assets - 1n : 0n),
        recommendedMaximum: formatStroops(balance),
        slippageBps: options.slippageBps,
        ledger: latest.sequence,
      };
    }
    // Cap the simulation at the holder's whole balance so the contract reports
    // the shares it needs instead of rejecting on a tighter cap. Asking for
    // more than the position is worth fails with MaxSharesExceeded.
    const { value, events } = await readServer(
      options.network,
      (server) =>
        simulateContractCall(
          server,
          entry.contractId,
          options.network.passphrase,
          "withdraw_assets",
          holder,
          i128(assets),
          i128(balance)
        ),
      readOpts
    );
    const burned = sharesBurnedFromSimulation(
      events,
      entry.contractId,
      options.walletAddress
    );
    if (burned === undefined) {
      throw new Error("Quote simulation did not report the shares to burn");
    }
    const paid = toBigInt(value);
    const preview = await simulateView(
      server,
      entry.contractId,
      options.network.passphrase,
      "preview_withdraw",
      holder,
      i128(burned)
    );
    const availableLiquidity = recordValue(preview, "available_liquidity");
    const padded =
      (burned * BigInt(10_000 + options.slippageBps) + 9_999n) / 10_000n;
    const latest = await readServer(
      options.network,
      (server) => server.getLatestLedger(),
      readOpts
    );
    return {
      action: "withdraw_assets",
      expectedShares: formatStroops(burned),
      expectedAssets: formatStroops(paid),
      grossAssets: formatStroops(recordValue(preview, "gross_assets")),
      performanceFee: formatStroops(recordValue(preview, "fee")),
      treasuryShares: formatStroops(recordValue(preview, "treasury_shares")),
      availableLiquidity: formatStroops(availableLiquidity),
      depositCapHeadroom: null,
      maxWithdrawable: formatStroops(
        positionValue < availableLiquidity ? positionValue : availableLiquidity
      ),
      isLiquidityExceeded: false,
      networkFee: null,
      // The contract itself accepts a payout up to 1 stroop under `assets`.
      recommendedMinimum: formatStroops(assets > 0n ? assets - 1n : 0n),
      recommendedMaximum: formatStroops(padded < balance ? padded : balance),
      slippageBps: options.slippageBps,
      ledger: latest.sequence,
    };
  }

  if (!options.shares)
    throw new Error("shares is required for withdrawal quotes");
  const shares = toStroops(options.shares);
  const result = (await readServer(
    options.network,
    (server) =>
      simulateView(
        server,
        entry.contractId,
        options.network.passphrase,
        "preview_withdraw",
        Address.fromString(options.walletAddress).toScVal(),
        i128(shares)
      ),
    readOpts
  )) as Record<string, unknown>;
  const assetsOut = recordValue(result, "assets_out");
  const grossAssets = recordValue(result, "gross_assets");
  const performanceFee = recordValue(result, "fee");
  const treasuryShares = recordValue(result, "treasury_shares");
  const availableLiquidity = recordValue(result, "available_liquidity");
  const balance = toBigInt(
    await simulateView(
      server,
      entry.contractId,
      options.network.passphrase,
      "get_position",
      Address.fromString(options.walletAddress).toScVal()
    )
  );
  const positionPreview = await simulateView(
    server,
    entry.contractId,
    options.network.passphrase,
    "preview_withdraw",
    Address.fromString(options.walletAddress).toScVal(),
    i128(balance)
  );
  const positionValue = recordValue(positionPreview, "gross_assets");
  const recommended =
    (assetsOut * BigInt(10_000 - options.slippageBps)) / 10_000n;
  const latest = await readServer(
    options.network,
    (server) => server.getLatestLedger(),
    readOpts
  );
  return {
    action: "withdraw",
    expectedAssets: formatStroops(assetsOut),
    grossAssets: formatStroops(grossAssets),
    performanceFee: formatStroops(performanceFee),
    treasuryShares: formatStroops(treasuryShares),
    availableLiquidity: formatStroops(availableLiquidity),
    depositCapHeadroom: null,
    maxWithdrawable: formatStroops(
      positionValue < availableLiquidity ? positionValue : availableLiquidity
    ),
    isLiquidityExceeded: grossAssets > availableLiquidity,
    networkFee: null,
    recommendedMinimum: formatStroops(recommended),
    slippageBps: options.slippageBps,
    ledger: latest.sequence,
  };
}

function formatStroops(value: bigint): string {
  const whole = value / 10_000_000n;
  const remainder = value % 10_000_000n;
  if (remainder === 0n) return whole.toString();
  return `${whole}.${remainder.toString().padStart(7, "0").replace(/0+$/, "")}`;
}

/** Returns the latest closed ledger sequence for the given network. */
export async function getLatestLedgerSequence(
  network: StellarNetwork
): Promise<number> {
  const latest = await readServer(
    network,
    (server) => server.getLatestLedger(),
    { timeoutMs: 12_000 }
  );
  return latest.sequence;
}
