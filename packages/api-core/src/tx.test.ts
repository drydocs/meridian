import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@meridian/stellar-sdk-helpers", async (importOriginal) => ({
  ContractSimulationError: (
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>()
  ).ContractSimulationError,
  InvalidTransactionError: (
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>()
  ).InvalidTransactionError,
  MissingTrustlineError: (
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>()
  ).MissingTrustlineError,
  TransactionOutcomeUnknownError: (
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>()
  ).TransactionOutcomeUnknownError,
  InsufficientFeeError: (
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>()
  ).InsufficientFeeError,
  InsufficientXlmError: (
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>()
  ).InsufficientXlmError,
  OnChainFailureError: (
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>()
  ).OnChainFailureError,
  StaleSequenceError: (
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>()
  ).StaleSequenceError,
  TransactionExpiredError: (
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>()
  ).TransactionExpiredError,
  buildDepositTx: vi.fn(async () => ({
    xdr: "DEPOSIT_XDR",
    fee: "100",
    simulationResult: "95000000",
  })),
  buildWithdrawTx: vi.fn(async () => ({
    xdr: "WITHDRAW_XDR",
    fee: "100",
    simulationResult: "49500000",
  })),
  buildWithdrawAssetsTx: vi.fn(async () => ({
    xdr: "WITHDRAW_ASSETS_XDR",
    fee: "100",
    simulationResult: "50000000",
  })),
  buildSetPausedTx: vi.fn(async () => ({ xdr: "PAUSE_XDR", fee: "100" })),
  buildCancelMigrationTx: vi.fn(async () => ({
    xdr: "CANCEL_XDR",
    fee: "100",
  })),
  buildAddTrustlineTx: vi.fn(async () => ({ xdr: "TRUST_XDR" })),
  submitTx: vi.fn(async () => ({ hash: "HASH" })),
  getTxStatus: vi.fn(async (hash: string) => ({ status: "SUCCESS", hash })),
  assertRequiredTrustlines: vi.fn(async () => undefined),
  quoteVaultAction: vi.fn(
    async ({
      action,
    }: {
      action: "deposit" | "withdraw" | "withdraw_assets";
    }) => ({
      action,
      expectedShares:
        action === "deposit"
          ? "9.5"
          : action === "withdraw_assets"
            ? "4.8"
            : undefined,
      expectedAssets:
        action === "withdraw"
          ? "4.75"
          : action === "withdraw_assets"
            ? "5"
            : undefined,
      grossAssets: "5",
      performanceFee: "0.1",
      treasuryShares: "0.05",
      availableLiquidity: "10",
      depositCapHeadroom: null,
      maxWithdrawable: "10",
      isLiquidityExceeded: false,
      networkFee: null,
      ledger: 123,
      recommendedMinimum:
        action === "deposit"
          ? "9.4525"
          : action === "withdraw_assets"
            ? "4.9999999"
            : "4.72625",
      ...(action === "withdraw_assets" ? { recommendedMaximum: "4.824" } : {}),
      slippageBps: 50,
    })
  ),
  KNOWN_POOLS: {
    testnet: {
      "meridian-usdc": {
        id: "meridian-usdc",
        name: "Meridian",
        protocol: "meridian",
        label: "USDC Vault",
        contractId: "CAIQBVLBIUWQGE6DQUHDMZ2QWI7QP6KTCN7GP2BIZ6JZC4ES47JO4SSM",
        assetId: "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU",
        asset: "USDC",
      },
      "blend-usdc-fixed": {
        id: "blend-usdc-fixed",
        name: "Blend Capital",
        protocol: "blend",
        label: "Fixed Pool",
        contractId: "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF",
        assetId: "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU",
        asset: "USDC",
      },
    },
    mainnet: {
      "meridian-usdc": {
        id: "meridian-usdc",
        name: "Meridian",
        protocol: "meridian",
        label: "USDC Vault",
        contractId: "CBRAD5MD7CCXNXRLRGTRKG4NNZKR3N643VUEBNJGWB2L6KLZDLFWMXHQ",
        assetId: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
        asset: "USDC",
      },
      "blend-usdc-fixed": {
        id: "blend-usdc-fixed",
        name: "Blend Capital",
        protocol: "blend",
        label: "Fixed Pool",
        contractId: "CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD",
        assetId: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
        asset: "USDC",
      },
    },
  },
}));

vi.mock("./position-tracking", () => ({
  trackPositionHistoryUser: vi.fn(async () => undefined),
}));

import {
  INTERNAL_CONTRACT_ERRORS,
  handleDepositRequest,
  handleWithdrawRequest,
  handleWithdrawAssetsRequest,
  handleAddTrustlineRequest,
  handleSetPausedRequest,
  handleCancelMigrationRequest,
  handleSubmitRequest,
  handleQuoteRequest,
  handleTxStatusRequest,
} from "./tx";
import {
  buildDepositTx,
  buildWithdrawTx,
  buildWithdrawAssetsTx,
  buildAddTrustlineTx,
  buildSetPausedTx,
  buildCancelMigrationTx,
  submitTx,
  getTxStatus,
  ContractSimulationError,
  assertRequiredTrustlines,
  InvalidTransactionError,
  MissingTrustlineError,
  quoteVaultAction,
  TransactionOutcomeUnknownError,
  TransactionExpiredError,
  StaleSequenceError,
  InsufficientFeeError,
  InsufficientXlmError,
  OnChainFailureError,
} from "@meridian/stellar-sdk-helpers";
import { trackPositionHistoryUser } from "./position-tracking";
import { createInMemoryIdempotencyStore } from "./idempotency";

const PUBKEY = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const USER_FIXABLE_MESSAGES: Record<number, string> = {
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

// The per-action fallback txErrorResult passes to sanitizeTxError, which is
// what a non-Error rejection ends up producing.
const FALLBACK_MESSAGES = {
  deposit: "Failed to build deposit transaction",
  withdraw: "Failed to build withdraw transaction",
} as const;

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.useRealTimers());

describe.each([
  ["deposit", handleDepositRequest, buildDepositTx],
  ["withdraw", handleWithdrawRequest, buildWithdrawTx],
] as const)("%s contract rejections", (action, handler, builder) => {
  it.each([
    [18, 400, USER_FIXABLE_MESSAGES[18]],
    [15, 400, USER_FIXABLE_MESSAGES[15]],
    [3, 400, USER_FIXABLE_MESSAGES[3]],
    [4, 400, USER_FIXABLE_MESSAGES[4]],
    [5, 400, USER_FIXABLE_MESSAGES[5]],
    [6, 400, USER_FIXABLE_MESSAGES[6]],
    [7, 400, USER_FIXABLE_MESSAGES[7]],
    [8, 400, USER_FIXABLE_MESSAGES[8]],
    [
      17,
      500,
      "The adapter reported no assets while shares are still outstanding.",
    ],
    [40, 400, USER_FIXABLE_MESSAGES[40]],
    [23, 500, "The adapter did not credit any shares for this deposit."],
    [24, 500, "The vault hit a divide-by-zero in adapter accounting."],
  ] as const)(
    "returns %i as HTTP %i with a friendly message",
    async (code, status, message) => {
      const err = new ContractSimulationError(
        code,
        `HostError: Error(Contract, #${code})\nEvent log`
      );
      vi.mocked(builder).mockRejectedValueOnce(err);
      const result = await handler({
        walletAddress: PUBKEY,
        vaultId: "meridian-usdc",
        amount: "10",
        shares: "5",
        riskAcknowledged: true,
      });
      expect(result.status).toBe(status);
      if (status === 400) {
        expect(result.body).toEqual({ error: message });
      } else {
        expect(result.body).toEqual({ error: FALLBACK_MESSAGES[action] });
      }
      expect(result.error).toBe(err);
    }
  );

  it.each([...INTERNAL_CONTRACT_ERRORS])(
    "keeps contract error %i on the HTTP 500 fallback",
    async (code) => {
      vi.mocked(builder).mockRejectedValueOnce(
        new ContractSimulationError(
          code,
          `HostError: Error(Contract, #${code})`
        )
      );
      const result = await handler({
        walletAddress: PUBKEY,
        vaultId: "meridian-usdc",
        amount: "10",
        shares: "5",
        riskAcknowledged: true,
      });
      expect(result.status).toBe(500);
      expect(result.body).toEqual({ error: FALLBACK_MESSAGES[action] });
    }
  );

  it("maps user-fixable codes from generic Error messages to HTTP 400", async () => {
    const err = new Error("Simulation failed: Error(Contract, #3)");
    vi.mocked(builder).mockRejectedValueOnce(err);
    const result = await handler({
      walletAddress: PUBKEY,
      vaultId: "meridian-usdc",
      amount: "10",
      shares: "5",
      riskAcknowledged: true,
    });
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: USER_FIXABLE_MESSAGES[3] });
  });

  // contractErrorCode can only read a discriminant off a ContractSimulationError
  // or an Error. Anything else — a thrown string, a null, a plain object — has
  // to fall through it rather than blow up while the response is being built.
  it.each([
    ["a thrown string", "boom"],
    ["a thrown null", null],
    ["a thrown plain object", { code: 18 }],
  ] as const)(
    "maps %s to HTTP 500 with the fallback message",
    async (_label, thrown) => {
      vi.mocked(builder).mockRejectedValueOnce(thrown);
      const result = await handler({
        walletAddress: PUBKEY,
        vaultId: "meridian-usdc",
        amount: "10",
        shares: "5",
        riskAcknowledged: true,
      });
      expect(result.status).toBe(500);
      // sanitizeTxError returns the fallback for any non-Error value.
      expect(result.body).toEqual({ error: FALLBACK_MESSAGES[action] });
      expect(result.error).toBe(thrown);
    }
  );
});

describe("handleDepositRequest", () => {
  it("uses one deadline for trustline checks and simulation together", async () => {
    vi.useFakeTimers();
    vi.mocked(assertRequiredTrustlines).mockImplementationOnce(
      () => new Promise<void>((resolve) => setTimeout(resolve, 5_000))
    );
    vi.mocked(buildDepositTx).mockImplementationOnce(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                xdr: "DEPOSIT_XDR",
                fee: "100",
                simulationResult: "95000000",
              }),
            5_000
          )
        )
    );

    const resultPromise = handleDepositRequest({
      walletAddress: PUBKEY,
      vaultId: "blend-usdc-fixed",
      amount: "10",
      riskAcknowledged: true,
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(buildDepositTx).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(resultPromise).resolves.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(2_000);
    vi.useRealTimers();
  });

  it("returns 400 listing the missing fields", async () => {
    const result = await handleDepositRequest({ walletAddress: PUBKEY });
    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      error:
        "vaultId: Invalid input: expected string, received undefined; amount: Invalid input: expected string, received undefined; riskAcknowledged: Invalid input: expected true",
    });
  });

  it("rejects a deposit request missing risk acknowledgement", async () => {
    const result = await handleDepositRequest({
      walletAddress: PUBKEY,
      vaultId: "blend-usdc-fixed",
      amount: "10",
    });
    expect(result.status).toBe(400);
    expect(buildDepositTx).not.toHaveBeenCalled();
  });

  it("builds the deposit transaction and returns the XDR", async () => {
    const result = await handleDepositRequest({
      walletAddress: PUBKEY,
      vaultId: "blend-usdc-fixed",
      amount: "10",
      riskAcknowledged: true,
    });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      xdr: "DEPOSIT_XDR",
      fee: "100",
      simulationResult: "95000000",
    });
    expect(result.error).toBeUndefined();
    expect(buildDepositTx).toHaveBeenCalledWith(
      "blend-usdc-fixed",
      PUBKEY,
      "10",
      expect.anything(),
      "9.4525"
    );
    expect(trackPositionHistoryUser).toHaveBeenCalledWith(PUBKEY);
  });

  it("passes min_shares_out when provided in deposit request", async () => {
    const result = await handleDepositRequest({
      walletAddress: PUBKEY,
      vaultId: "blend-usdc-fixed",
      amount: "10",
      min_shares_out: "9.5",
      riskAcknowledged: true,
    });
    expect(result.status).toBe(200);
    expect(buildDepositTx).toHaveBeenCalledWith(
      "blend-usdc-fixed",
      PUBKEY,
      "10",
      expect.anything(),
      "9.5"
    );
    expect(quoteVaultAction).not.toHaveBeenCalled();
  });

  it("returns an allowlisted builder error while retaining it for logging", async () => {
    const err = new Error("USDC trustline missing");
    vi.mocked(buildDepositTx).mockRejectedValueOnce(err);
    const result = await handleDepositRequest({
      walletAddress: PUBKEY,
      vaultId: "blend-usdc-fixed",
      amount: "10",
      riskAcknowledged: true,
    });
    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: "USDC trustline missing" });
    expect(result.error).toBe(err);
    expect(trackPositionHistoryUser).not.toHaveBeenCalled();
  });
});

describe("handleWithdrawRequest", () => {
  it("returns 400 when shares is missing", async () => {
    const result = await handleWithdrawRequest({
      walletAddress: PUBKEY,
      vaultId: "v",
    });
    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      error: "shares: Invalid input: expected string, received undefined",
    });
  });

  it("builds the withdraw transaction, defaulting min_usdc_out to the quote minimum", async () => {
    const result = await handleWithdrawRequest({
      walletAddress: PUBKEY,
      vaultId: "blend-usdc-fixed",
      shares: "5",
    });
    expect(result.body).toEqual({
      xdr: "WITHDRAW_XDR",
      fee: "100",
      simulationResult: "49500000",
    });
    expect(buildWithdrawTx).toHaveBeenCalledWith(
      "blend-usdc-fixed",
      PUBKEY,
      "5",
      expect.anything(),
      "4.72625"
    );
    expect(trackPositionHistoryUser).toHaveBeenCalledWith(PUBKEY);
  });

  it("forwards an explicit min_usdc_out to buildWithdrawTx", async () => {
    await handleWithdrawRequest({
      walletAddress: PUBKEY,
      vaultId: "blend-usdc-fixed",
      shares: "5",
      min_usdc_out: "4.9",
    });
    expect(buildWithdrawTx).toHaveBeenCalledWith(
      "blend-usdc-fixed",
      PUBKEY,
      "5",
      expect.anything(),
      "4.9"
    );
    expect(quoteVaultAction).not.toHaveBeenCalled();
  });

  it("hides internal builder errors from the caller while retaining them for logging", async () => {
    const err = new Error("withdraw failed");
    vi.mocked(buildWithdrawTx).mockRejectedValueOnce(err);
    const result = await handleWithdrawRequest({
      walletAddress: PUBKEY,
      vaultId: "blend-usdc-fixed",
      shares: "5",
    });
    expect(result.status).toBe(500);
    expect(result.body).toEqual({
      error: "Failed to build withdraw transaction",
    });
    expect(result.error).toBe(err);
    expect(trackPositionHistoryUser).not.toHaveBeenCalled();
  });
});

describe("handleWithdrawAssetsRequest", () => {
  const body = {
    walletAddress: PUBKEY,
    vaultId: "meridian-usdc",
    assets: "5",
  };

  it("returns 400 when assets is missing", async () => {
    const result = await handleWithdrawAssetsRequest({
      walletAddress: PUBKEY,
      vaultId: "meridian-usdc",
    });
    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      error: "assets: Invalid input: expected string, received undefined",
    });
    expect(buildWithdrawAssetsTx).not.toHaveBeenCalled();
  });

  it.each(["0", "0.0000000", "-1", "1.12345678", "abc"])(
    "returns 400 for the invalid assets value %s",
    async (assets) => {
      const result = await handleWithdrawAssetsRequest({ ...body, assets });
      expect(result.status).toBe(400);
      expect(buildWithdrawAssetsTx).not.toHaveBeenCalled();
    }
  );

  it("defaults max_shares_in to the quoted share cap", async () => {
    const result = await handleWithdrawAssetsRequest(body);

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      xdr: "WITHDRAW_ASSETS_XDR",
      fee: "100",
      simulationResult: "50000000",
    });
    expect(quoteVaultAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "withdraw_assets",
        assets: "5",
        slippageBps: 50,
      })
    );
    expect(buildWithdrawAssetsTx).toHaveBeenCalledWith(
      "meridian-usdc",
      PUBKEY,
      "5",
      "4.824",
      expect.anything()
    );
    expect(assertRequiredTrustlines).toHaveBeenCalledOnce();
    expect(trackPositionHistoryUser).toHaveBeenCalledWith(PUBKEY);
  });

  it("forwards an explicit max_shares_in without quoting", async () => {
    await handleWithdrawAssetsRequest({ ...body, max_shares_in: "6" });

    expect(buildWithdrawAssetsTx).toHaveBeenCalledWith(
      "meridian-usdc",
      PUBKEY,
      "5",
      "6",
      expect.anything()
    );
    expect(quoteVaultAction).not.toHaveBeenCalled();
  });

  it("returns 400 with the trustline message when a trustline is missing", async () => {
    const err = new MissingTrustlineError(["USDC"]);
    vi.mocked(assertRequiredTrustlines).mockRejectedValueOnce(err);
    const result = await handleWithdrawAssetsRequest(body);
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: err.message });
    expect(buildWithdrawAssetsTx).not.toHaveBeenCalled();
  });

  it.each([
    [31, USER_FIXABLE_MESSAGES[31]],
    [4, USER_FIXABLE_MESSAGES[4]],
    [6, USER_FIXABLE_MESSAGES[6]],
    [7, USER_FIXABLE_MESSAGES[7]],
    [8, USER_FIXABLE_MESSAGES[8]],
    [41, USER_FIXABLE_MESSAGES[41]],
  ] as const)(
    "maps contract error %i from the builder to HTTP 400",
    async (code, message) => {
      const err = new ContractSimulationError(
        code,
        `HostError: Error(Contract, #${code})\nEvent log`
      );
      vi.mocked(buildWithdrawAssetsTx).mockRejectedValueOnce(err);
      const result = await handleWithdrawAssetsRequest({
        ...body,
        max_shares_in: "1",
      });
      expect(result.status).toBe(400);
      expect(result.body).toEqual({ error: message });
      expect(result.error).toBe(err);
    }
  );

  it("maps MaxSharesExceeded raised while quoting an oversized amount to HTTP 400", async () => {
    vi.mocked(quoteVaultAction).mockRejectedValueOnce(
      new Error("Simulation failed: Error(Contract, #31)")
    );
    const result = await handleWithdrawAssetsRequest({
      ...body,
      assets: "1000000",
    });
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: USER_FIXABLE_MESSAGES[31] });
    expect(buildWithdrawAssetsTx).not.toHaveBeenCalled();
  });

  it("hides internal builder errors while retaining them for logging", async () => {
    const err = new Error("boom");
    vi.mocked(buildWithdrawAssetsTx).mockRejectedValueOnce(err);
    const result = await handleWithdrawAssetsRequest(body);
    expect(result.status).toBe(500);
    expect(result.body).toEqual({
      error: "Failed to build withdraw-assets transaction",
    });
    expect(result.error).toBe(err);
    expect(trackPositionHistoryUser).not.toHaveBeenCalled();
  });

  it("builds once for a repeated Idempotency-Key and replays the response", async () => {
    const options = {
      idempotencyKey: "withdraw-assets-1",
      store: createInMemoryIdempotencyStore(),
    };
    const first = await handleWithdrawAssetsRequest(body, options);
    const replay = await handleWithdrawAssetsRequest(body, options);

    expect(replay).toEqual(first);
    expect(buildWithdrawAssetsTx).toHaveBeenCalledOnce();
  });

  it("rejects a reused key with a different amount", async () => {
    const options = {
      idempotencyKey: "withdraw-assets-2",
      store: createInMemoryIdempotencyStore(),
    };
    await handleWithdrawAssetsRequest(body, options);
    const result = await handleWithdrawAssetsRequest(
      { ...body, assets: "6" },
      options
    );
    expect(result.status).toBe(409);
    expect(buildWithdrawAssetsTx).toHaveBeenCalledOnce();
  });
});

describe("trustline pre-validation", () => {
  it("returns 400 for deposit when USDC trustline is missing", async () => {
    vi.mocked(assertRequiredTrustlines).mockRejectedValueOnce(
      new MissingTrustlineError(["USDC"])
    );
    const result = await handleDepositRequest({
      walletAddress: PUBKEY,
      vaultId: "blend-usdc-fixed",
      amount: "10",
      riskAcknowledged: true,
    });
    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      error:
        "Missing USDC trustline. Add the trustline via POST /api/v1/tx/add-trustline before depositing or withdrawing.",
    });
    expect(buildDepositTx).not.toHaveBeenCalled();
  });

  it("returns 400 for withdraw when USDC trustline is missing", async () => {
    vi.mocked(assertRequiredTrustlines).mockRejectedValueOnce(
      new MissingTrustlineError(["USDC"])
    );
    const result = await handleWithdrawRequest({
      walletAddress: PUBKEY,
      vaultId: "blend-usdc-fixed",
      shares: "5",
    });
    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      error:
        "Missing USDC trustline. Add the trustline via POST /api/v1/tx/add-trustline before depositing or withdrawing.",
    });
    expect(buildWithdrawTx).not.toHaveBeenCalled();
  });

  it("checks trustlines before building a deposit", async () => {
    await handleDepositRequest({
      walletAddress: PUBKEY,
      vaultId: "blend-usdc-fixed",
      amount: "10",
      riskAcknowledged: true,
    });
    expect(assertRequiredTrustlines).toHaveBeenCalledWith(
      PUBKEY,
      expect.anything(),
      "USDC"
    );
  });
});

describe("handleAddTrustlineRequest", () => {
  it("returns 400 without a wallet address", async () => {
    const result = await handleAddTrustlineRequest({});
    expect(result.status).toBe(400);
  });

  it("returns the trustline XDR", async () => {
    const result = await handleAddTrustlineRequest({ walletAddress: PUBKEY });
    expect(result.body).toEqual({ xdr: "TRUST_XDR" });
  });

  it("hides builder errors from the caller while retaining them for logging", async () => {
    const err = new Error("trustline build failed");
    vi.mocked(buildAddTrustlineTx).mockRejectedValueOnce(err);
    const result = await handleAddTrustlineRequest({ walletAddress: PUBKEY });
    expect(result.status).toBe(500);
    expect(result.body).toEqual({
      error: "Failed to build trustline transaction",
    });
    expect(result.error).toBe(err);
  });
});

describe("handleSetPausedRequest", () => {
  it.each([
    ["an empty body", {}],
    [
      "a missing paused flag",
      { walletAddress: PUBKEY, vaultId: "meridian-usdc" },
    ],
    [
      "a non-boolean paused flag",
      { walletAddress: PUBKEY, vaultId: "meridian-usdc", paused: "yes" },
    ],
    [
      "an invalid wallet address",
      { walletAddress: "nope", vaultId: "meridian-usdc", paused: true },
    ],
  ])("returns 400 for %s", async (_label, body) => {
    const result = await handleSetPausedRequest(body);
    expect(result.status).toBe(400);
    expect(buildSetPausedTx).not.toHaveBeenCalled();
  });

  it("builds the transaction for the requested state", async () => {
    const result = await handleSetPausedRequest({
      walletAddress: PUBKEY,
      vaultId: "meridian-usdc",
      paused: true,
    });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ xdr: "PAUSE_XDR", fee: "100" });
    expect(buildSetPausedTx).toHaveBeenCalledWith(
      "meridian-usdc",
      PUBKEY,
      true,
      expect.anything()
    );
  });

  it("hides builder errors from the caller while retaining them for logging", async () => {
    const err = new Error("vault lookup failed");
    vi.mocked(buildSetPausedTx).mockRejectedValueOnce(err);
    const result = await handleSetPausedRequest({
      walletAddress: PUBKEY,
      vaultId: "meridian-usdc",
      paused: false,
    });
    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: "Failed to build pause transaction" });
    expect(result.error).toBe(err);
  });
});

describe("handleCancelMigrationRequest", () => {
  it.each([
    ["an empty body", {}],
    ["a missing vault", { walletAddress: PUBKEY }],
    ["an invalid wallet address", { walletAddress: "nope", vaultId: "v" }],
  ])("returns 400 for %s", async (_label, body) => {
    const result = await handleCancelMigrationRequest(body);
    expect(result.status).toBe(400);
    expect(buildCancelMigrationTx).not.toHaveBeenCalled();
  });

  it("builds the unsigned cancel transaction", async () => {
    const result = await handleCancelMigrationRequest({
      walletAddress: PUBKEY,
      vaultId: "meridian-usdc",
    });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ xdr: "CANCEL_XDR", fee: "100" });
    expect(buildCancelMigrationTx).toHaveBeenCalledWith(
      "meridian-usdc",
      PUBKEY,
      expect.anything()
    );
  });

  it("hides builder errors from the caller while retaining them for logging", async () => {
    const err = new Error("vault lookup failed");
    vi.mocked(buildCancelMigrationTx).mockRejectedValueOnce(err);
    const result = await handleCancelMigrationRequest({
      walletAddress: PUBKEY,
      vaultId: "meridian-usdc",
    });
    expect(result.status).toBe(500);
    expect(result.body).toEqual({
      error: "Failed to build cancel migration transaction",
    });
    expect(result.error).toBe(err);
  });
});

describe("handleSubmitRequest", () => {
  it("returns 400 without an xdr", async () => {
    const result = await handleSubmitRequest({});
    expect(result.status).toBe(400);
  });

  it("submits and returns the tx hash", async () => {
    const result = await handleSubmitRequest({ xdr: "SIGNED" });
    expect(result.body).toEqual({ hash: "HASH" });
  });

  it("returns a distinct outcome-unknown response with the accepted hash", async () => {
    vi.mocked(submitTx).mockResolvedValueOnce({
      hash: "HASH",
      status: "PENDING",
    } as Awaited<ReturnType<typeof submitTx>>);
    const result = await handleSubmitRequest({ xdr: "SIGNED" });
    expect(result.status).toBe(202);
    expect(result.body).toEqual({
      hash: "HASH",
      status: "PENDING",
    });
    expect(submitTx).toHaveBeenCalledWith("SIGNED", expect.anything(), {
      timeoutMs: expect.any(Number),
    });
  });

  it("does not race signed submission against the upstream request deadline", async () => {
    vi.useFakeTimers();
    let resolveSubmission!: (
      result: Awaited<ReturnType<typeof submitTx>>
    ) => void;
    vi.mocked(submitTx).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSubmission = resolve;
        })
    );

    const response = handleSubmitRequest({ xdr: "SIGNED" });
    await vi.advanceTimersByTimeAsync(8_001);
    expect(submitTx).toHaveBeenCalledOnce();

    resolveSubmission({
      hash: "HASH",
      status: "PENDING",
    } as Awaited<ReturnType<typeof submitTx>>);
    await expect(response).resolves.toMatchObject({
      status: 202,
      body: { hash: "HASH", status: "PENDING" },
    });
  });

  it("includes the hash when the RPC submission times out ambiguously", async () => {
    vi.mocked(submitTx).mockRejectedValueOnce(
      new TransactionOutcomeUnknownError("HASH")
    );
    const result = await handleSubmitRequest({ xdr: "SIGNED" });
    expect(result.status).toBe(202);
    expect(result.body).toEqual({
      hash: "HASH",
      status: "OUTCOME_UNKNOWN",
      code: "TRANSACTION_OUTCOME_UNKNOWN",
    });
  });

  it("hides submit errors from the caller while retaining them for logging", async () => {
    const err = new Error("submit failed");
    vi.mocked(submitTx).mockRejectedValueOnce(err);
    const result = await handleSubmitRequest({ xdr: "SIGNED" });
    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: "Failed to submit transaction" });
    expect(result.error).toBe(err);
  });

  it("maps user-fixable contract codes on submit to HTTP 400", async () => {
    const err = new ContractSimulationError(
      18,
      "HostError: Error(Contract, #18)"
    );
    vi.mocked(submitTx).mockRejectedValueOnce(err);
    const result = await handleSubmitRequest({ xdr: "SIGNED" });
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: USER_FIXABLE_MESSAGES[18] });
  });

  // error class -> HTTP status -> API code; never the generic message
  it.each([
    [new TransactionExpiredError(), 409, "TX_EXPIRED"],
    [new StaleSequenceError(), 409, "TX_STALE"],
    [new InsufficientFeeError(), 409, "TX_FEE_TOO_LOW"],
    [new InsufficientXlmError(), 400, "TX_NO_XLM"],
    [
      new OnChainFailureError("HASH", "invokeHostFunctionTrapped"),
      422,
      "TX_FAILED",
    ],
  ] as const)("maps %s to %i %s", async (err, status, code) => {
    vi.mocked(submitTx).mockRejectedValueOnce(err);
    const result = await handleSubmitRequest({ xdr: "SIGNED" });
    expect(result.status).toBe(status);
    expect(result.body).toMatchObject({ code });
    expect(result.body).not.toEqual({ error: "Failed to submit transaction" });
    expect(result.error).toBe(err);
  });

  it("returns the result code for a failed transaction", async () => {
    vi.mocked(submitTx).mockRejectedValueOnce(
      new OnChainFailureError("HASH", "invokeHostFunctionTrapped")
    );
    const result = await handleSubmitRequest({ xdr: "SIGNED" });
    expect(result.body).toMatchObject({
      code: "TX_FAILED",
      resultCode: "invokeHostFunctionTrapped",
    });
  });

  it("answers 400 when the signed envelope cannot be parsed", async () => {
    const err = new InvalidTransactionError(new Error("bad xdr"));
    vi.mocked(submitTx).mockRejectedValueOnce(err);
    const result = await handleSubmitRequest({ xdr: "SIGNED" });
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: err.message });
  });
});

describe("handleQuoteRequest withdraw_assets", () => {
  it("quotes the shares to burn and the recommended cap", async () => {
    const result = await handleQuoteRequest({
      action: "withdraw_assets",
      walletAddress: PUBKEY,
      vaultId: "meridian-usdc",
      assets: "5",
    });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      action: "withdraw_assets",
      expectedShares: "4.8",
      recommendedMaximum: "4.824",
    });
    expect(quoteVaultAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "withdraw_assets", assets: "5" })
    );
  });

  it("returns 400 when assets is missing", async () => {
    const result = await handleQuoteRequest({
      action: "withdraw_assets",
      walletAddress: PUBKEY,
      vaultId: "meridian-usdc",
    });
    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      error: "assets: assets is required for withdraw_assets quotes",
    });
  });
});

describe("handleQuoteRequest", () => {
  it("quotes a deposit with the default slippage minimum", async () => {
    const result = await handleQuoteRequest({
      action: "deposit",
      walletAddress: PUBKEY,
      vaultId: "blend-usdc-fixed",
      amount: "10",
    });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      action: "deposit",
      expectedShares: "9.5",
      recommendedMinimum: "9.4525",
      slippageBps: 50,
    });
  });

  it("quotes a withdrawal and returns expected assets", async () => {
    const result = await handleQuoteRequest({
      action: "withdraw",
      walletAddress: PUBKEY,
      vaultId: "blend-usdc-fixed",
      shares: "5",
    });

    it("passes the selected slippage to the server quote", async () => {
      const result = await handleQuoteRequest({
        action: "deposit",
        walletAddress: PUBKEY,
        vaultId: "blend-usdc-fixed",
        amount: "10",
        slippageBps: 100,
      });

      expect(result.status).toBe(200);
      expect(quoteVaultAction).toHaveBeenCalledWith(
        expect.objectContaining({ slippageBps: 100 })
      );
    });

    it("rejects quote slippage above 500 bps", async () => {
      const result = await handleQuoteRequest({
        action: "deposit",
        walletAddress: PUBKEY,
        vaultId: "blend-usdc-fixed",
        amount: "10",
        slippageBps: 501,
      });

      expect(result.status).toBe(400);
      expect(quoteVaultAction).not.toHaveBeenCalled();
    });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      action: "withdraw",
      expectedAssets: "4.75",
      recommendedMinimum: "4.72625",
      slippageBps: 50,
    });
  });

  it("rejects missing deposit or withdrawal amounts", async () => {
    expect(
      (
        await handleQuoteRequest({
          action: "deposit",
          walletAddress: PUBKEY,
          vaultId: "v",
        })
      ).status
    ).toBe(400);
    expect(
      (
        await handleQuoteRequest({
          action: "withdraw",
          walletAddress: PUBKEY,
          vaultId: "v",
        })
      ).status
    ).toBe(400);
  });

  it("maps paused and simulation failures clearly", async () => {
    vi.mocked(quoteVaultAction).mockRejectedValueOnce(
      new Error("Deposits are currently paused")
    );
    expect(
      (
        await handleQuoteRequest({
          action: "deposit",
          walletAddress: PUBKEY,
          vaultId: "v",
          amount: "10",
        })
      ).body
    ).toEqual({ error: "Deposits are currently paused" });

    vi.mocked(quoteVaultAction).mockRejectedValueOnce(
      new Error("simulation failed")
    );
    expect(
      (
        await handleQuoteRequest({
          action: "withdraw",
          walletAddress: PUBKEY,
          vaultId: "v",
          shares: "5",
        })
      ).status
    ).toBe(500);
  });
});

describe("Idempotency-Key handling", () => {
  const depositBody = {
    walletAddress: PUBKEY,
    vaultId: "meridian-usdc",
    amount: "10",
    riskAcknowledged: true,
  };

  it("builds a deposit once for a repeated key and replays the response", async () => {
    const store = createInMemoryIdempotencyStore();
    const options = { idempotencyKey: "deposit-1", store };

    const first = await handleDepositRequest(depositBody, options);
    const replay = await handleDepositRequest(depositBody, options);

    expect(replay).toEqual(first);
    expect(buildDepositTx).toHaveBeenCalledOnce();
  });

  it("rejects a reused key with a different deposit amount", async () => {
    const store = createInMemoryIdempotencyStore();
    const options = { idempotencyKey: "deposit-2", store };
    await handleDepositRequest(depositBody, options);

    const result = await handleDepositRequest(
      { ...depositBody, amount: "11" },
      options
    );

    expect(result.status).toBe(409);
    expect(buildDepositTx).toHaveBeenCalledOnce();
  });

  it("submits a signed transaction once for a repeated key", async () => {
    const store = createInMemoryIdempotencyStore();
    const options = { idempotencyKey: "submit-1", store };

    await handleSubmitRequest({ xdr: "SIGNED" }, options);
    const replay = await handleSubmitRequest({ xdr: "SIGNED" }, options);

    expect(replay.body).toEqual({ hash: "HASH" });
    expect(submitTx).toHaveBeenCalledOnce();
  });

  it("allows a retry with the same key after a failed submission", async () => {
    const store = createInMemoryIdempotencyStore();
    const options = { idempotencyKey: "submit-2", store };
    vi.mocked(submitTx).mockRejectedValueOnce(new Error("rpc down"));

    expect((await handleSubmitRequest({ xdr: "SIGNED" }, options)).status).toBe(
      500
    );
    expect((await handleSubmitRequest({ xdr: "SIGNED" }, options)).status).toBe(
      200
    );
    expect(submitTx).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      "withdraw",
      handleWithdrawRequest,
      { walletAddress: PUBKEY, vaultId: "meridian-usdc", shares: "5" },
      buildWithdrawTx,
    ],
    [
      "add-trustline",
      handleAddTrustlineRequest,
      { walletAddress: PUBKEY },
      buildAddTrustlineTx,
    ],
    [
      "set-paused",
      handleSetPausedRequest,
      { walletAddress: PUBKEY, vaultId: "meridian-usdc", paused: true },
      buildSetPausedTx,
    ],
  ] as const)(
    "builds %s once for a repeated key",
    async (_name, handler, body, builder) => {
      const options = {
        idempotencyKey: "build-1",
        store: createInMemoryIdempotencyStore(),
      };

      await handler(body as never, options);
      await handler(body as never, options);

      expect(builder).toHaveBeenCalledOnce();
    }
  );

  it("does not apply idempotency to a request without a key", async () => {
    await handleDepositRequest(depositBody);
    await handleDepositRequest(depositBody);
    expect(buildDepositTx).toHaveBeenCalledTimes(2);
  });
});

describe("handleTxStatusRequest", () => {
  const VALID_HASH = "a".repeat(64);

  it.each(["", "abc", "g".repeat(64), "a".repeat(63), "a".repeat(65), null])(
    "returns 400 for an invalid transaction hash: %s",
    async (badHash) => {
      const result = await handleTxStatusRequest(badHash);
      expect(result.status).toBe(400);
      expect(getTxStatus).not.toHaveBeenCalled();
    }
  );

  it.each(["SUCCESS", "FAILED", "NOT_FOUND"] as const)(
    "normalizes hash and returns %s from Soroban RPC",
    async (rpcStatus) => {
      vi.mocked(getTxStatus).mockResolvedValueOnce({
        status: rpcStatus,
        hash: VALID_HASH,
      });

      const result = await handleTxStatusRequest(VALID_HASH.toUpperCase());

      expect(result.status).toBe(200);
      expect(result.body).toEqual({ status: rpcStatus, hash: VALID_HASH });
      expect(getTxStatus).toHaveBeenCalledWith(VALID_HASH, expect.any(Object));
    }
  );

  it("returns 500 when Soroban RPC lookup fails", async () => {
    vi.mocked(getTxStatus).mockRejectedValueOnce(new Error("RPC down"));

    const result = await handleTxStatusRequest(VALID_HASH);

    expect(result.status).toBe(500);
    expect(result.error).toBeInstanceOf(Error);
  });
});
