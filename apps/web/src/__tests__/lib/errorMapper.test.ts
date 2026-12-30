import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  isRebuildableError,
  mapError,
  ReviewExpiredError,
  TransactionNotConfirmedError,
  WALLET_DISCONNECTED_ERROR,
} from "../../lib/errorMapper";
import type { TFunction } from "i18next";
import { WalletTimeoutError, WalletCancelledError } from "../../lib/wallet";

// Minimal t() that returns the key (and optionally the interpolation params
// for the unknownWithRef case), so tests are independent of translation file content.
const t = ((key: string, opts?: Record<string, unknown>) => {
  if (opts && Object.keys(opts).length) {
    return `${key}(${JSON.stringify(opts)})`;
  }
  return key;
}) as unknown as TFunction;

describe("mapError", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["PENDING", "errors.transactionPending"],
    ["OUTCOME_UNKNOWN", "errors.transactionOutcomeUnknown"],
  ] as const)("maps %s status with its hash", (status, key) => {
    expect(
      mapError(new TransactionNotConfirmedError(status, "TX_HASH"), t)
    ).toEqual({ message: `${key}({"hash":"TX_HASH"})` });
  });

  // ---- WalletConnect v2 numeric error codes ----------------------------------

  const walletConnectCodeCases: Array<[number, string, string]> = [
    [5000, "User rejected", "walletConnect.signRejected"],
    [5001, "User disapproved chains", "walletConnect.chainUnsupported"],
    [6000, "User disconnected", "walletConnect.walletDisconnected"],
    [8000, "Session expired", "walletConnect.sessionExpired"],
  ];

  walletConnectCodeCases.forEach(([code, message, expectedKey]) => {
    it(`maps WalletConnect code ${code} → ${expectedKey}`, () => {
      const result = mapError({ code, message }, t);
      expect(result.message).toBe(expectedKey);
      expect(result.referenceCode).toBeUndefined();
      expect(console.error).not.toHaveBeenCalled();
    });
  });

  it("falls through to existing mapping for an object with an unknown code", () => {
    const plainUnknown = mapError(
      { code: 9999, message: "Unknown RPC error" },
      t
    );
    expect(plainUnknown.message).toBe("errors.unknown");

    const errorWithUnknownCode = Object.assign(
      new Error("User declined request"),
      { code: 9999 }
    );
    expect(mapError(errorWithUnknownCode, t).message).toBe(
      "errors.walletDeclined"
    );
  });

  // ---- non-Error values -------------------------------------------------------

  it("returns fallbackKey for a non-Error throw when fallbackKey is given", () => {
    const result = mapError("oops", t, "vaultActions.depositFailed");
    expect(result.message).toBe("vaultActions.depositFailed");
  });

  it("returns errors.unknown for a non-Error throw without a fallbackKey", () => {
    const result = mapError(42, t);
    expect(result.message).toBe("errors.unknown");
  });

  // ---- known server messages --------------------------------------------------

  const knownCases: Array<[string, string]> = [
    [
      "Deposits are currently paused. Try again later.",
      "errors.depositsPaused",
    ],
    ["Enter an amount greater than zero.", "errors.zeroAmount"],
    [
      "This deposit is too small to receive any shares. Deposit a larger amount.",
      "errors.depositTooSmall",
    ],
    [
      "The vault has no shares to withdraw against.",
      "errors.noSharesOutstanding",
    ],
    [
      "This withdrawal is too small to return any USDC. Withdraw a larger amount.",
      "errors.withdrawalTooSmall",
    ],
    ["Insufficient shares for this withdrawal.", "errors.insufficientShares"],
    [
      "Withdrawal returned less USDC than your minimum. Adjust slippage and retry.",
      "errors.withdrawalSlippage",
    ],
    [
      "Slippage tolerance exceeded. Adjust slippage and retry.",
      "errors.slippageExceeded",
    ],
    [
      "That USDC amount needs more shares than your maximum allows. Try a smaller amount or retry.",
      "errors.maxSharesExceeded",
    ],
    [
      "This deposit would exceed the vault's deposit cap. Try a smaller amount.",
      "errors.depositCapExceeded",
    ],
    [
      "Failed to build withdraw-assets transaction",
      "errors.withdrawBuildFailed",
    ],
    [
      "Missing USDC trustline. Add the trustline via POST /api/v1/tx/add-trustline before depositing or withdrawing.",
      "errors.missingUsdcTrustline",
    ],
    [
      "Missing MUSDC trustline. Add the trustline via POST /api/v1/tx/add-trustline before depositing or withdrawing.",
      "errors.missingTrustline",
    ],
    [
      "Missing required trustlines: USDC, MUSDC. Add them via POST /api/v1/tx/add-trustline before depositing or withdrawing.",
      "errors.missingTrustline",
    ],
    ["USDC trustline missing", "errors.missingUsdcTrustline"],
    ["All required trustlines already exist", "errors.trustlinesAlreadyExist"],
    ["Failed to build deposit transaction", "errors.depositBuildFailed"],
    ["Failed to build withdraw transaction", "errors.withdrawBuildFailed"],
    ["Failed to build trustline transaction", "errors.trustlineBuildFailed"],
    ["Failed to submit transaction", "errors.submitFailed"],
    [WALLET_DISCONNECTED_ERROR, "errors.walletDisconnected"],
    ["User declined access", "errors.walletDeclined"],
    ["User declined request", "errors.walletDeclined"],
    ["User cancelled", "errors.walletDeclined"],
    ["User rejected", "errors.walletDeclined"],
    ["Signing cancelled", "errors.walletDeclined"],
    ["Connection cancelled", "errors.walletDeclined"],
  ];

  it("names the asset for a missing EURC trustline", () => {
    const result = mapError(
      new Error(
        "Missing EURC trustline. Add the trustline via POST /api/v1/tx/add-trustline before depositing or withdrawing."
      ),
      t
    );
    expect(result.message).toBe(
      'errors.missingAssetTrustline({"asset":"EURC"})'
    );
  });

  knownCases.forEach(([serverMessage, expectedKey]) => {
    it(`maps known message "${serverMessage.slice(0, 50)}…" → ${expectedKey}`, () => {
      const result = mapError(new Error(serverMessage), t);
      expect(result.message).toBe(expectedKey);
      expect(result.referenceCode).toBeUndefined();
    });
  });

  it("does not log to console.error for a known mapped message", () => {
    mapError(new Error("Deposits are currently paused. Try again later."), t);
    expect(console.error).not.toHaveBeenCalled();
  });

  // ---- MissingTrustlineError dynamic variants ---------------------------------

  it("maps dynamic MissingTrustlineError message with extra assets", () => {
    const result = mapError(
      new Error(
        "Missing USDC, MUSDC trustlines. Add them via POST /api/v1/tx/add-trustline before depositing or withdrawing."
      ),
      t
    );
    expect(result.message).toBe("errors.missingTrustline");
  });

  // ---- wallet decline dynamic variants ----------------------------------------

  it("maps dynamic wallet decline messages via pattern match", () => {
    const declineMessages = [
      "User cancelled the request",
      "User rejected the request",
      "User declined to sign",
    ];
    for (const msg of declineMessages) {
      const result = mapError(new Error(msg), t);
      expect(result.message).toBe("errors.walletDeclined");
    }
  });

  it("does not treat on-chain or network failures as a wallet decline", () => {
    // The decline pattern is anchored to a leading decline verb, so a message
    // that merely contains one of those words further on — e.g. a contract or
    // network rejection — must not be misreported as "You declined the
    // request" (it falls through to the unmapped path instead).
    const notDecline = [
      "Transaction rejected",
      "Transaction declined by the network",
    ];
    for (const msg of notDecline) {
      const result = mapError(new Error(msg), t);
      expect(result.message).not.toBe("errors.walletDeclined");
    }
  });

  // ---- named fallback with ref code ------------------------------------------

  it("uses the named fallback with a reference code for unrecognised Error messages", () => {
    const result = mapError(
      new Error("Transaction ${hash} failed on-chain"),
      t,
      "vaultActions.depositFailed"
    );
    // fallbackWithRef interpolates the action label and ref code
    expect(result.message).toMatch(/errors\.fallbackWithRef/);
    expect(result.referenceCode).toMatch(/^[0-9A-F]{6}$/);
    expect(console.error).toHaveBeenCalledOnce();
  });

  it("logs the raw error when falling back to the named key", () => {
    const err = new Error("some internal message");
    mapError(err, t, "vaultActions.withdrawalFailed");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("unmapped error"),
      expect.stringMatching(/^[0-9A-F]{6}$/),
      err
    );
  });

  // ---- fully unknown ----------------------------------------------------------

  it("returns unknownWithRef with a reference code for an unrecognised Error without a fallback", () => {
    const result = mapError(new Error("HostError: some internal detail"), t);
    expect(result.message).toMatch(/errors\.unknownWithRef/);
    expect(result.referenceCode).toMatch(/^[0-9A-F]{6}$/);
  });

  it("produces the same reference code for the same message text", () => {
    const err = new Error("Simulation failed: HostError");
    const a = mapError(err, t);
    const b = mapError(err, t);
    expect(a.referenceCode).toBe(b.referenceCode);
  });

  it("produces different reference codes for different messages", () => {
    const a = mapError(new Error("error alpha"), t);
    const b = mapError(new Error("error beta"), t);
    expect(a.referenceCode).not.toBe(b.referenceCode);
  });

  it("logs the raw error for unknown errors", () => {
    const err = new Error("HostError: opaque");
    mapError(err, t);
    // console.error is called as:
    //   console.error("[Meridian] unmapped error (ref=%s):", code, err)
    // The second argument is the reference code string itself, not a
    // "ref=…" formatted string; the format specifier lives in arg 1.
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("unmapped error"),
      expect.stringMatching(/^[0-9A-F]{6}$/),
      err
    );
  });

  it("does not expose the raw message in the returned message string", () => {
    const raw = "Simulation failed: HostError. Contract(123)";
    const result = mapError(new Error(raw), t);
    expect(result.message).not.toContain(raw);
    expect(result.message).not.toContain("HostError");
  });
});

// ---- locale key parity -------------------------------------------------------
// These tests verify the new keys exist in both translation files, mirroring
// the structure already enforced by apps/web/src/__tests__/i18n.test.ts.

import en from "../../../messages/en.json";
import fr from "../../../messages/fr.json";

describe("errors i18n keys", () => {
  const errorKeys = [
    "depositsPaused",
    "insufficientShares",
    "zeroAmount",
    "depositTooSmall",
    "noSharesOutstanding",
    "withdrawalTooSmall",
    "withdrawalSlippage",
    "adapterLiquidityInsufficient",
    "slippageExceeded",
    "maxSharesExceeded",
    "depositCapExceeded",
    "missingUsdcTrustline",
    "missingAssetTrustline",
    "missingTrustline",
    "trustlinesAlreadyExist",
    "depositBuildFailed",
    "withdrawBuildFailed",
    "trustlineBuildFailed",
    "submitFailed",
    "walletDisconnected",
    "walletDeclined",
    "unknown",
    "unknownWithRef",
    "fallbackWithRef",
  ];

  type TranslationFile = { errors?: Record<string, string> };

  errorKeys.forEach((key) => {
    it(`en has errors.${key}`, () => {
      expect(typeof (en as unknown as TranslationFile).errors?.[key]).toBe(
        "string"
      );
    });

    it(`fr has errors.${key}`, () => {
      expect(typeof (fr as unknown as TranslationFile).errors?.[key]).toBe(
        "string"
      );
    });
  });
});

describe("mapError — typed wallet errors", () => {
  it("maps a wallet timeout to its dedicated message", () => {
    expect(mapError(new WalletTimeoutError("connect", 90_000), t)).toEqual({
      message: "errors.walletTimeout",
    });
  });

  it("maps a wallet cancellation to its dedicated message", () => {
    expect(mapError(new WalletCancelledError("sign"), t)).toEqual({
      message: "errors.walletCancelled",
    });
  });
});

describe("mapError submit rejections (#1648)", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const coded = (code: string, resultCode?: string) =>
    Object.assign(new Error("Failed to submit transaction"), {
      code,
      resultCode,
    });

  // API code -> localized message, never the generic text
  it.each([
    ["TX_EXPIRED", "errors.txExpired", true],
    ["TX_STALE", "errors.txStale", true],
    ["TX_FEE_TOO_LOW", "errors.txFeeTooLow", true],
    ["TX_NO_XLM", "errors.txNoXlm", false],
  ] as const)("maps %s to %s", (code, key, rebuildable) => {
    const { message } = mapError(coded(code), t, "vaultActions.depositFailed");
    expect(message).toBe(key);
    expect(message).not.toBe("vaultActions.depositFailed");
    expect(isRebuildableError(coded(code))).toBe(rebuildable);
  });

  it("shows the result code for a failed transaction", () => {
    const { message } = mapError(
      coded("TX_FAILED", "invokeHostFunctionTrapped"),
      t,
      "vaultActions.depositFailed"
    );
    expect(message).toBe(
      'errors.txFailed({"resultCode":"invokeHostFunctionTrapped"})'
    );
    expect(isRebuildableError(coded("TX_FAILED"))).toBe(false);
  });

  it("maps an expired review to its own message and rebuilds", () => {
    const err = new ReviewExpiredError();
    expect(mapError(err, t).message).toBe("errors.reviewExpired");
    expect(isRebuildableError(err)).toBe(true);
  });

  it("does not rebuild for unrelated errors", () => {
    expect(isRebuildableError(new Error("boom"))).toBe(false);
    expect(isRebuildableError(coded("SOMETHING_ELSE"))).toBe(false);
    expect(isRebuildableError(null)).toBe(false);
  });
});
