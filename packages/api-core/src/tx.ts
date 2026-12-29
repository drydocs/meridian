import {
  APP_NETWORK,
  DepositRequestSchema,
  WithdrawRequestSchema,
  WithdrawAssetsRequestSchema,
  TrustlineRequestSchema,
  CancelMigrationRequestSchema,
  SetPausedRequestSchema,
  SubmitRequestSchema,
  QuoteRequestSchema,
  DEFAULT_SLIPPAGE_BPS,
  formatZodError,
  sanitizeTxError,
  type SupportedStablecoin,
} from "@meridian/shared";
import {
  buildDepositTx,
  buildWithdrawTx,
  buildWithdrawAssetsTx,
  buildAddTrustlineTx,
  buildCancelMigrationTx,
  buildSetPausedTx,
  submitTx,
  getTxStatus,
  ContractSimulationError,
  assertRequiredTrustlines,
  InsufficientFeeError,
  InsufficientXlmError,
  InvalidTransactionError,
  MissingTrustlineError,
  OnChainFailureError,
  quoteVaultAction,
  StaleSequenceError,
  TransactionExpiredError,
  TransactionOutcomeUnknownError,
} from "@meridian/stellar-sdk-helpers";
import { KNOWN_POOLS } from "@meridian/stellar-sdk-helpers";
import { UpstreamDeadlineError } from "@meridian/shared";
import { trackPositionHistoryUser } from "./position-tracking";
import { runIdempotently, type IdempotencyOptions } from "./idempotency";
import type { RouteResult } from "./types";
import {
  deadlineResult,
  UPSTREAM_TIMEOUT_MS,
  withUpstreamDeadline,
} from "./deadline";

/**
 * Vault ContractError discriminants that the caller can correct (slippage,
 * pause, balance, amount) rather than server/infrastructure failures.
 * Source: packages/contracts/vault/src/errors.rs
 * Note: vault has DepositsPaused but no WithdrawalsPaused variant.
 */
export const USER_FIXABLE_CONTRACT_ERRORS: Readonly<Record<number, string>> = {
  3: "Deposits are currently paused. Try again later.",
  4: "Enter an amount greater than zero.",
  5: "This deposit is too small to receive any shares. Deposit a larger amount.",
  6: "The vault has no shares to withdraw against.",
  7: "Insufficient shares for this withdrawal.",
  8: "This withdrawal is too small to return any USDC. Withdraw a larger amount.",
  15: "Withdrawal returned less USDC than your minimum. Adjust slippage and retry.",
  18: "Slippage tolerance exceeded. Adjust slippage and retry.",
  31: "That USDC amount needs more shares than your maximum allows. Try a smaller amount or retry.",
  40: "This deposit would exceed the vault's deposit cap. Try a smaller amount.",
  41: "Insufficient liquidity in the underlying yield protocol for this withdrawal. Try a smaller amount or retry later.",
};

/**
 * Every other vault ContractError discriminant: administration, migration,
 * initialization, adapter and accounting checks a depositor cannot cause or
 * correct, so they stay a 500. `contract-errors.test.ts` requires each code in
 * errors.rs to be in this set or the table above, never both.
 */
export const INTERNAL_CONTRACT_ERRORS: ReadonlySet<number> = new Set([
  1, 2, 9, 10, 11, 12, 13, 14, 16, 17, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28,
  29, 30, 32, 33, 34, 35, 36, 37, 38, 39, 42, 43, 44,
]);

/**
 * Transaction errors safe to relay to API callers. Everything else returns the
 * route's generic fallback so SDK diagnostics and assertion text stay in logs.
 */
const CALLER_FACING_TX_ERRORS = new Set([
  "All required trustlines already exist",
  "USDC trustline missing",
]);

const CONTRACT_ERROR_CODE = /Error\(\s*Contract\s*,\s*#(\d+)\s*\)/i;

/**
 * Resolve the stablecoin asset for a vault from KNOWN_POOLS.
 * Throws if the vaultId is not found in KNOWN_POOLS.
 */
function resolveAssetForVault(
  vaultId: string,
  network: "testnet" | "mainnet"
): SupportedStablecoin {
  const pool = KNOWN_POOLS[network][vaultId];
  if (!pool || !pool.asset) {
    throw new Error(
      `Vault not configured: ${vaultId}. Add it to KNOWN_POOLS with an asset field.`
    );
  }
  return pool.asset as SupportedStablecoin;
}

function contractErrorCode(err: unknown): number | undefined {
  if (err instanceof ContractSimulationError) return err.code;
  if (err instanceof Error) {
    const match = err.message.match(CONTRACT_ERROR_CODE);
    if (match?.[1]) return Number(match[1]);
  }
  return undefined;
}

/** Map user-fixable contract rejections to HTTP 400; everything else stays 500. */
function txErrorResult(err: unknown, fallback: string): RouteResult {
  const code = contractErrorCode(err);
  if (code !== undefined) {
    const friendly = USER_FIXABLE_CONTRACT_ERRORS[code];
    if (friendly) {
      return { status: 400, body: { error: friendly }, error: err };
    }
  }
  const message = sanitizeTxError(err, fallback);
  return {
    status: 500,
    body: {
      error: CALLER_FACING_TX_ERRORS.has(message) ? message : fallback,
    },
    error: err,
  };
}

function txFailureResult(err: unknown, fallback: string): RouteResult {
  return err instanceof UpstreamDeadlineError
    ? deadlineResult(err, fallback)
    : txErrorResult(err, fallback);
}

async function depositRequest(body: unknown): Promise<RouteResult> {
  const parsed = DepositRequestSchema.safeParse(body);
  if (!parsed.success) {
    return { status: 400, body: { error: formatZodError(parsed.error) } };
  }

  try {
    const { walletAddress, vaultId, amount, min_shares_out } = parsed.data;
    const asset = resolveAssetForVault(vaultId, APP_NETWORK.network);
    const result = await withUpstreamDeadline(async () => {
      await assertRequiredTrustlines(walletAddress, APP_NETWORK, asset);
      let protectedMinimum = min_shares_out;
      if (!protectedMinimum) {
        const quote = await quoteVaultAction({
          action: "deposit",
          walletAddress,
          vaultId,
          amount,
          network: APP_NETWORK,
          slippageBps: DEFAULT_SLIPPAGE_BPS,
        });
        protectedMinimum = quote.recommendedMinimum;
      }
      return buildDepositTx(
        vaultId,
        walletAddress,
        amount,
        APP_NETWORK,
        protectedMinimum
      );
    }, "deposit preparation");
    await trackPositionHistoryUser(walletAddress);
    return { status: 200, body: result };
  } catch (err) {
    if (err instanceof MissingTrustlineError) {
      return { status: 400, body: { error: err.message }, error: err };
    }
    return txFailureResult(err, "Failed to build deposit transaction");
  }
}

async function withdrawRequest(body: unknown): Promise<RouteResult> {
  const parsed = WithdrawRequestSchema.safeParse(body);
  if (!parsed.success) {
    return { status: 400, body: { error: formatZodError(parsed.error) } };
  }

  try {
    const { walletAddress, vaultId, shares, min_usdc_out } = parsed.data;
    const asset = resolveAssetForVault(vaultId, APP_NETWORK.network);
    const result = await withUpstreamDeadline(async () => {
      await assertRequiredTrustlines(walletAddress, APP_NETWORK, asset);
      let protectedMinimum = min_usdc_out;
      if (!protectedMinimum) {
        const quote = await quoteVaultAction({
          action: "withdraw",
          walletAddress,
          vaultId,
          shares,
          network: APP_NETWORK,
          slippageBps: DEFAULT_SLIPPAGE_BPS,
        });
        protectedMinimum = quote.recommendedMinimum;
      }
      return buildWithdrawTx(
        vaultId,
        walletAddress,
        shares,
        APP_NETWORK,
        protectedMinimum
      );
    }, "withdraw preparation");
    await trackPositionHistoryUser(walletAddress);
    return { status: 200, body: result };
  } catch (err) {
    if (err instanceof MissingTrustlineError) {
      return { status: 400, body: { error: err.message }, error: err };
    }
    return txFailureResult(err, "Failed to build withdraw transaction");
  }
}

/**
 * `max_shares_in` defaults to the quoted shares plus slippage. The quote
 * already caps it at the holder's balance, so a full-balance request can never
 * ask for more shares than the holder owns.
 */
async function withdrawAssetsRequest(body: unknown): Promise<RouteResult> {
  const parsed = WithdrawAssetsRequestSchema.safeParse(body);
  if (!parsed.success) {
    return { status: 400, body: { error: formatZodError(parsed.error) } };
  }

  try {
    const { walletAddress, vaultId, assets, max_shares_in } = parsed.data;
    const asset = resolveAssetForVault(vaultId, APP_NETWORK.network);
    const result = await withUpstreamDeadline(async () => {
      await assertRequiredTrustlines(walletAddress, APP_NETWORK, asset);
      let protectedMaximum = max_shares_in;
      if (!protectedMaximum) {
        const quote = await quoteVaultAction({
          action: "withdraw_assets",
          walletAddress,
          vaultId,
          assets,
          network: APP_NETWORK,
          slippageBps: DEFAULT_SLIPPAGE_BPS,
        });
        if (!quote.recommendedMaximum) {
          throw new Error("Quote did not return a share cap");
        }
        protectedMaximum = quote.recommendedMaximum;
      }
      return buildWithdrawAssetsTx(
        vaultId,
        walletAddress,
        assets,
        protectedMaximum,
        APP_NETWORK
      );
    }, "withdraw-assets preparation");
    await trackPositionHistoryUser(walletAddress);
    return { status: 200, body: result };
  } catch (err) {
    if (err instanceof MissingTrustlineError) {
      return { status: 400, body: { error: err.message }, error: err };
    }
    return txFailureResult(err, "Failed to build withdraw-assets transaction");
  }
}

async function addTrustlineRequest(body: unknown): Promise<RouteResult> {
  const parsed = TrustlineRequestSchema.safeParse(body);
  if (!parsed.success) {
    return { status: 400, body: { error: formatZodError(parsed.error) } };
  }

  try {
    const { walletAddress, asset } = parsed.data;
    const result = await withUpstreamDeadline(
      () => buildAddTrustlineTx(walletAddress, APP_NETWORK, asset),
      "trustline transaction"
    );
    return { status: 200, body: result };
  } catch (err) {
    return txFailureResult(err, "Failed to build trustline transaction");
  }
}

/**
 * Builds the unsigned `set_paused` transaction for the admin dashboard. The
 * route does not decide who may pause: the vault contract rejects the call
 * unless the source account is its admin, so a non-admin gets a transaction
 * that fails simulation or submission.
 */
async function setPausedRequest(body: unknown): Promise<RouteResult> {
  const parsed = SetPausedRequestSchema.safeParse(body);
  if (!parsed.success) {
    return { status: 400, body: { error: formatZodError(parsed.error) } };
  }

  try {
    const { walletAddress, vaultId, paused } = parsed.data;
    const result = await withUpstreamDeadline(
      () => buildSetPausedTx(vaultId, walletAddress, paused, APP_NETWORK),
      "pause transaction"
    );
    return { status: 200, body: result };
  } catch (err) {
    return txFailureResult(err, "Failed to build pause transaction");
  }
}

/**
 * Maps a typed submit-time or on-chain failure to its own status and `code`.
 * The server never retries these: an expired, stale or underpriced transaction
 * has to be rebuilt and signed again, which only the client can do. Returns
 * undefined for any other error.
 */
function submitFailureResult(err: unknown): RouteResult | undefined {
  if (err instanceof TransactionExpiredError) {
    return {
      status: 409,
      body: {
        error:
          "The transaction expired before it could be submitted. Review it again to build a new one.",
        code: "TX_EXPIRED",
      },
      error: err,
    };
  }
  if (err instanceof StaleSequenceError) {
    return {
      status: 409,
      body: {
        error:
          "The account changed after this transaction was built. Review it again to build a new one.",
        code: "TX_STALE",
      },
      error: err,
    };
  }
  if (err instanceof InsufficientFeeError) {
    return {
      status: 409,
      body: {
        error:
          "The network fee was too low for current demand. Review it again to build a new one with an updated fee.",
        code: "TX_FEE_TOO_LOW",
      },
      error: err,
    };
  }
  if (err instanceof InsufficientXlmError) {
    return {
      status: 400,
      body: {
        error:
          "The account does not hold enough XLM to pay the network fee. Add XLM and try again.",
        code: "TX_NO_XLM",
      },
      error: err,
    };
  }
  if (err instanceof OnChainFailureError) {
    return {
      status: 422,
      body: {
        error: `The transaction failed (${err.resultCode}).`,
        code: "TX_FAILED",
        resultCode: err.resultCode,
      },
      error: err,
    };
  }
  return undefined;
}

/**
 * Builds the unsigned `cancel_migration` transaction for the admin dashboard.
 * As with `set_paused`, the vault contract decides who may cancel: it rejects
 * any source account that is not its admin, and `NoPendingMigration` when
 * there is nothing to cancel.
 */
async function cancelMigrationRequest(body: unknown): Promise<RouteResult> {
  const parsed = CancelMigrationRequestSchema.safeParse(body);
  if (!parsed.success) {
    return { status: 400, body: { error: formatZodError(parsed.error) } };
  }

  try {
    const { walletAddress, vaultId } = parsed.data;
    const result = await withUpstreamDeadline(
      () => buildCancelMigrationTx(vaultId, walletAddress, APP_NETWORK),
      "cancel migration transaction"
    );
    return { status: 200, body: result };
  } catch (err) {
    return txFailureResult(err, "Failed to build cancel migration transaction");
  }
}

async function submitRequest(body: unknown): Promise<RouteResult> {
  const parsed = SubmitRequestSchema.safeParse(body);
  if (!parsed.success) {
    return { status: 400, body: { error: formatZodError(parsed.error) } };
  }

  try {
    // Do not race a signed submission against the request deadline. The RPC
    // helper waits for normal ledger confirmation and returns 202 only when
    // the transaction was accepted but its final outcome could not be read.
    const result = await submitTx(parsed.data.xdr, APP_NETWORK, {
      timeoutMs: UPSTREAM_TIMEOUT_MS,
    });
    if (result.status === "PENDING") {
      return {
        status: 202,
        body: {
          hash: result.hash,
          status: "PENDING",
        },
      };
    }
    return { status: 200, body: result };
  } catch (err) {
    if (err instanceof InvalidTransactionError) {
      return { status: 400, body: { error: err.message }, error: err };
    }
    if (err instanceof TransactionOutcomeUnknownError) {
      return {
        status: 202,
        body: {
          hash: err.hash,
          status: "OUTCOME_UNKNOWN",
          code: err.code,
        },
        error: err,
      };
    }
    return (
      submitFailureResult(err) ??
      txFailureResult(err, "Failed to submit transaction")
    );
  }
}

export async function handleQuoteRequest(body: unknown): Promise<RouteResult> {
  const parsed = QuoteRequestSchema.safeParse(body);
  if (!parsed.success) {
    return { status: 400, body: { error: formatZodError(parsed.error) } };
  }

  try {
    const {
      action,
      walletAddress,
      vaultId,
      amount,
      shares,
      assets,
      slippageBps,
    } = parsed.data;
    const quote = await withUpstreamDeadline(
      () =>
        quoteVaultAction({
          action,
          walletAddress,
          vaultId,
          amount,
          shares,
          assets,
          network: APP_NETWORK,
          slippageBps: slippageBps ?? DEFAULT_SLIPPAGE_BPS,
        }),
      "transaction quote"
    );
    return { status: 200, body: quote };
  } catch (err) {
    if (
      err instanceof Error &&
      err.message === "Deposits are currently paused"
    ) {
      return { status: 400, body: { error: err.message }, error: err };
    }
    return txFailureResult(err, "Failed to simulate transaction quote");
  }
}

// The six routes below accept an `Idempotency-Key` (see idempotency.ts), so a
// retry after a timeout replays the first response instead of building or
// submitting again. `quote` is a read-only estimate and is not keyed.

export function handleDepositRequest(
  body: unknown,
  options: IdempotencyOptions = {}
): Promise<RouteResult> {
  return runIdempotently("deposit", body, options, () => depositRequest(body));
}

export function handleWithdrawRequest(
  body: unknown,
  options: IdempotencyOptions = {}
): Promise<RouteResult> {
  return runIdempotently("withdraw", body, options, () =>
    withdrawRequest(body)
  );
}

export function handleWithdrawAssetsRequest(
  body: unknown,
  options: IdempotencyOptions = {}
): Promise<RouteResult> {
  return runIdempotently("withdraw-assets", body, options, () =>
    withdrawAssetsRequest(body)
  );
}

export function handleAddTrustlineRequest(
  body: unknown,
  options: IdempotencyOptions = {}
): Promise<RouteResult> {
  return runIdempotently("add-trustline", body, options, () =>
    addTrustlineRequest(body)
  );
}

export function handleSetPausedRequest(
  body: unknown,
  options: IdempotencyOptions = {}
): Promise<RouteResult> {
  return runIdempotently("set-paused", body, options, () =>
    setPausedRequest(body)
  );
}

export function handleCancelMigrationRequest(
  body: unknown,
  options: IdempotencyOptions = {}
): Promise<RouteResult> {
  return runIdempotently("cancel-migration", body, options, () =>
    cancelMigrationRequest(body)
  );
}

export function handleSubmitRequest(
  body: unknown,
  options: IdempotencyOptions = {}
): Promise<RouteResult> {
  return runIdempotently("submit", body, options, () => submitRequest(body));
}

const TX_HASH_REGEX = /^[0-9a-fA-F]{64}$/;

export async function handleTxStatusRequest(
  hash: unknown
): Promise<RouteResult> {
  if (typeof hash !== "string" || !TX_HASH_REGEX.test(hash)) {
    return {
      status: 400,
      body: { error: "Invalid transaction hash: expected 64 hex characters" },
    };
  }
  const normalizedHash = hash.toLowerCase();
  try {
    const result = await withUpstreamDeadline(
      () => getTxStatus(normalizedHash, APP_NETWORK),
      "transaction status lookup"
    );
    return {
      status: 200,
      body: { status: result.status, hash: result.hash },
    };
  } catch (err) {
    return txFailureResult(err, "Failed to fetch transaction status");
  }
}
