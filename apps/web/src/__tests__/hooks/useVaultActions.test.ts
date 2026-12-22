import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useVaultActions } from "../../hooks/useVaultActions";
import { useWalletStore } from "../../store/wallet";
import { useToastStore } from "../../store/toast";
import { useTransactionReviewStore } from "../../store/transactionReview";

const mockLocale = vi.hoisted(() => ({ value: "en" }));

const invalidateQueries = vi.fn();
const setQueryData = vi.fn();
const getQueryData = vi.fn<(key: unknown[]) => unknown>(() => undefined);
vi.mock("@tanstack/react-query", async () => {
  const { useEffect, useRef, useState } = await import("react");

  function useQuery(options: {
    queryFn: () => Promise<unknown>;
    enabled?: boolean;
    refetchInterval?: (query: {
      state: { status: string; data: unknown };
    }) => number | false;
  }) {
    const [state, setState] = useState<{ status: string; data: unknown }>({
      status: "pending",
      data: undefined,
    });
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
      if (!options.enabled) return;
      let cancelled = false;

      function scheduleNext(current: { status: string; data: unknown }) {
        const next = options.refetchInterval?.({ state: current });
        if (next === false || next === undefined) return;
        timerRef.current = setTimeout(tick, next);
      }

      async function tick() {
        try {
          const data = await options.queryFn();
          if (cancelled) return;
          const next = { status: "success", data };
          setState(next);
          scheduleNext(next);
        } catch {
          if (cancelled) return;
          const next = { status: "error", data: undefined };
          setState(next);
          scheduleNext(next);
        }
      }

      void tick();
      return () => {
        cancelled = true;
        if (timerRef.current) clearTimeout(timerRef.current);
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [options.enabled]);

    return state;
  }

  return {
    useQueryClient: () => ({ invalidateQueries, setQueryData, getQueryData }),
    useQuery,
  };
});

vi.mock("../../lib/wallet", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/wallet")>();
  return {
    ...actual,
    wallet: {
      sign: vi.fn(async () => "SIGNED_XDR"),
      isAuthorized: vi.fn(async () => true),
    },
  };
});

vi.mock("../../lib/api", () => ({
  api: {
    addTrustline: vi.fn(async () => ({ xdr: "TRUSTLINE_XDR" })),
    buildDeposit: vi.fn(async () => ({ xdr: "DEPOSIT_XDR" })),
    buildWithdraw: vi.fn(async () => ({ xdr: "WITHDRAW_XDR" })),
    quoteWithdrawAssets: vi.fn(async () => ({
      action: "withdraw_assets",
      expectedShares: "2.4",
      expectedAssets: "5",
      recommendedMinimum: "4.9999999",
      recommendedMaximum: "2.412",
      slippageBps: 50,
    })),
    buildWithdrawAssets: vi.fn(async () => ({
      xdr: "WITHDRAW_ASSETS_XDR",
      fee: "125000",
      simulationResult: "50000000",
    })),
    submitTx: vi.fn(async () => ({ hash: "TX_HASH" })),
    getPositions: vi.fn(async () => ({ positions: [] })),
    getPublicVaultState: vi.fn(async () => ({
      protocol: "blend",
      adapterId: "adapter",
      // Live share price = 2.0 (assets/shares) — intentionally different from
      // any stale position.deposited/shares the panel might have cached.
      totalShares: 50,
      totalAssets: 100,
      paused: false,
    })),
  },
}));

vi.mock("react-i18next", () => {
  const translations: Record<string, string> = {
    "vaultActions.deposited": "Deposited",
    "vaultActions.withdrew": "Withdrew",
    "vaultActions.depositFailed": "Deposit failed",
    "vaultActions.withdrawalFailed": "Withdrawal failed",
    "vaultActions.vaultStateUnavailable": "Vault state unavailable",
    "vaultActions.accountCheckFailed": "Account check failed",
  };

  return {
    useTranslation: () => ({
      t: (key: string) => translations[key] ?? key,
      i18n: {
        get language() {
          return mockLocale.value;
        },
      },
    }),
  };
});

import { api } from "../../lib/api";
import { wallet } from "../../lib/wallet";
import { USDC_ISSUER, MUSDC_ISSUER, APP_NETWORK } from "@meridian/shared";

const KEY = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

/**
 * `setQueryData` calls that write the positions cache. Pricing a slippage
 * floor also writes `["vault-state"]` through the same client, so assertions
 * about the optimistic position have to look past it.
 */
function positionWrites(): unknown[][] {
  return setQueryData.mock.calls.filter(
    (call) => Array.isArray(call[0]) && call[0][0] === "positions"
  ) as unknown[][];
}

// Pulled from the source of truth rather than hardcoded, so these fixtures
// don't drift out of sync the next time the vault (and its mUSDC issuer) is
// redeployed, as happened with the previous hardcoded value in #514.
const APP_USDC_ISSUER = USDC_ISSUER[APP_NETWORK.network];
const APP_MUSDC_ISSUER = MUSDC_ISSUER[APP_NETWORK.network];

function bothTrustlinesHorizonResponse() {
  return new Response(
    JSON.stringify({
      balances: [
        {
          asset_type: "credit_alphanum4",
          asset_code: "USDC",
          asset_issuer: APP_USDC_ISSUER,
          balance: "100.0000000",
        },
        ...(APP_MUSDC_ISSUER
          ? [
              {
                asset_type: "credit_alphanum4",
                asset_code: "MUSDC",
                asset_issuer: APP_MUSDC_ISSUER,
                balance: "0.0000000",
              },
            ]
          : []),
      ],
    }),
    { status: 200 }
  );
}

// The review dialog is not mounted here. Stand in for the user: confirm a
// review as soon as its simulation is ready, and dismiss one that failed.
let stopReviewResponder = () => {};

beforeEach(() => {
  stopReviewResponder = useTransactionReviewStore.subscribe((state) => {
    if (state.status === "ready" && state.built) state.confirm();
    if (state.status === "failed") state.cancel();
  });
  mockLocale.value = "en";
  useWalletStore.setState({
    publicKey: KEY,
    connected: true,
  });
  useToastStore.setState({ toasts: [] });
  invalidateQueries.mockClear();
  setQueryData.mockClear();
  getQueryData.mockReset();
  getQueryData.mockImplementation(() => undefined);
  vi.clearAllMocks();
  // Stub fetch so both the proactive trustline check and hasBlendUsdcBalance
  // see USDC + mUSDC trustlines and a positive USDC balance, skipping the
  // add-trustline and testnet-faucet paths (those are covered in
  // useTrustlines.test.ts and useBlendFaucet.test.ts).
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => bothTrustlinesHorizonResponse())
  );
});

afterEach(() => {
  stopReviewResponder();
  useTransactionReviewStore.getState().cancel();
  vi.unstubAllGlobals();
});

describe("useVaultActions — deposit", () => {
  it("builds, signs, and submits a deposit successfully", async () => {
    const { result } = renderHook(() => useVaultActions());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.deposit(
        "10",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        true
      );
    });

    expect(ok).toBe(true);
    expect(api.buildDeposit).toHaveBeenCalledWith({
      walletAddress: KEY,
      vaultId: "blend-usdc-fixed",
      amount: "10",
      min_shares_out: "4.9750000",
      riskAcknowledged: true,
    });
    expect(wallet.sign).toHaveBeenCalledWith(
      "DEPOSIT_XDR",
      APP_NETWORK.passphrase,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(api.submitTx).toHaveBeenCalledWith({ xdr: "SIGNED_XDR" });
    expect(useToastStore.getState().toasts[0]).toMatchObject({
      kind: "success",
      message: "Deposited 10 USDC",
    });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["vaults"] });
  });

  it("passes minSharesOut when specified", async () => {
    const { result } = renderHook(() => useVaultActions());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.deposit(
        "10",
        "blend-usdc-fixed",
        "USDC",
        "9.5",
        true
      );
    });

    expect(ok).toBe(true);
    expect(api.buildDeposit).toHaveBeenCalledWith({
      walletAddress: KEY,
      vaultId: "blend-usdc-fixed",
      amount: "10",
      min_shares_out: "9.5",
      riskAcknowledged: true,
    });
  });

  it("canonicalizes French input before building the API request", async () => {
    mockLocale.value = "fr";
    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.deposit(
        "1 234,56",
        "blend-usdc-fixed",
        "USDC",
        "9.5",
        true
      );
    });

    expect(api.buildDeposit).toHaveBeenCalledWith(
      expect.objectContaining({ amount: "1234.56" })
    );
  });

  it("returns false without calling the API when risk has not been acknowledged", async () => {
    const { result } = renderHook(() => useVaultActions());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.deposit("10", "blend-usdc-fixed", "USDC");
    });

    expect(ok).toBe(false);
    expect(api.buildDeposit).not.toHaveBeenCalled();
  });

  it("returns false without calling the API when no publicKey", async () => {
    useWalletStore.setState({
      publicKey: null,
      connected: false,
    });
    const { result } = renderHook(() => useVaultActions());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.deposit("10", "v", "USDC");
    });

    expect(ok).toBe(false);
    expect(api.buildDeposit).not.toHaveBeenCalled();
  });

  it("optimistically raises the cached position for the depositing vault", async () => {
    const cached = [
      { vaultId: "blend-usdc-fixed", shares: 100, deposited: 100 },
      { vaultId: "other-vault", shares: 7, deposited: 7 },
    ];
    getQueryData.mockReturnValueOnce(cached);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.deposit(
        "10",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        true
      );
    });

    const writes = positionWrites();
    expect(writes).toHaveLength(1);

    // Mirrors the withdraw flow: the cache entry is computed eagerly from the
    // pre-submit snapshot and written back as a value, not an updater fn.
    const [key, updated] = writes[0] as [unknown, typeof cached];
    expect(key).toEqual(["positions", KEY]);
    expect(updated[0]).toMatchObject({ shares: 110, deposited: 110 });
    // Unrelated positions are passed through untouched.
    expect(updated[1]).toBe(cached[1]);
  });

  it("converts the deposit through the implied share price when deposited differs from shares", async () => {
    // 100 shares backed by 120 USDC -> implied share price 1.2, so a 10 USDC
    // deposit mints 10 / 1.2 = 8.333… shares. A raw `shares + amount` (110)
    // or an inverted `amount * impliedSharePrice` (112) both fail this.
    const cached = [
      { vaultId: "blend-usdc-fixed", shares: 100, deposited: 120 },
    ];
    getQueryData.mockReturnValueOnce(cached);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.deposit(
        "10",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        true
      );
    });

    const [, updated] = positionWrites()[0] as [unknown, typeof cached];
    expect(updated[0].shares).toBeCloseTo(100 + 10 / 1.2, 10);
    expect(updated[0].shares).not.toBe(110);
    expect(updated[0].shares).not.toBe(112);
    expect(updated[0].deposited).toBe(130);
  });

  it("does not fabricate a position when none is cached yet", async () => {
    getQueryData.mockReturnValueOnce(undefined);

    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.deposit(
        "10",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        true
      );
    });

    expect(positionWrites()).toHaveLength(0);
  });
});

describe("useVaultActions — withdraw", () => {
  it("builds, signs, and submits a withdrawal successfully", async () => {
    const { result } = renderHook(() => useVaultActions());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.withdraw("5", "blend-usdc-fixed", "USDC");
    });

    expect(ok).toBe(true);
    expect(api.buildWithdraw).toHaveBeenCalledWith({
      walletAddress: KEY,
      vaultId: "blend-usdc-fixed",
      shares: "5",
      min_usdc_out: "8.9550000",
    });
    expect(wallet.sign).toHaveBeenCalled();
    expect(useToastStore.getState().toasts[0]).toMatchObject({
      kind: "success",
      message: "Withdrew 5 USDC",
    });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["vaults"] });
  });

  it("passes minUsdcOut when specified", async () => {
    const { result } = renderHook(() => useVaultActions());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.withdraw(
        "5",
        "blend-usdc-fixed",
        "USDC",
        "4.8"
      );
    });

    expect(ok).toBe(true);
    expect(api.buildWithdraw).toHaveBeenCalledWith({
      walletAddress: KEY,
      vaultId: "blend-usdc-fixed",
      shares: "5",
      min_usdc_out: "4.8",
    });
  });

  it("returns false without a wallet prompt when the withdrawal cannot be built", async () => {
    vi.mocked(api.buildWithdraw).mockRejectedValueOnce(
      new Error("Insufficient shares")
    );
    const { result } = renderHook(() => useVaultActions());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.withdraw("5", "blend-usdc-fixed", "USDC");
    });

    expect(ok).toBe(false);
    expect(wallet.sign).not.toHaveBeenCalled();
  });
});

describe("useVaultActions — withdraw an exact USDC amount", () => {
  const position = {
    vaultId: "blend-usdc-fixed",
    shares: 10,
    deposited: 20,
    earned: 2,
    entryTime: 0,
  };

  it("quotes, then builds with the quoted share cap and signs the result", async () => {
    const { result } = renderHook(() => useVaultActions());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.withdraw(
        "5",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        "usdc"
      );
    });

    expect(ok).toBe(true);
    expect(api.quoteWithdrawAssets).toHaveBeenCalledWith({
      walletAddress: KEY,
      vaultId: "blend-usdc-fixed",
      assets: "5",
    });
    expect(api.buildWithdrawAssets).toHaveBeenCalledWith({
      walletAddress: KEY,
      vaultId: "blend-usdc-fixed",
      assets: "5",
      max_shares_in: "2.412",
    });
    // The share-count route and its vault-state slippage floor stay unused.
    expect(api.buildWithdraw).not.toHaveBeenCalled();
    expect(api.getPublicVaultState).not.toHaveBeenCalled();
    expect(wallet.sign).toHaveBeenCalled();
    expect(useToastStore.getState().toasts[0]).toMatchObject({
      kind: "success",
      message: "Withdrew 5 USDC",
    });
  });

  it("shows the shares to burn in the review before the wallet is asked", async () => {
    const reviewSpy = vi.spyOn(useTransactionReviewStore.getState(), "review");
    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.withdraw(
        "5",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        "usdc"
      );
    });

    const [request, prepare] = reviewSpy.mock.calls[0]!;
    reviewSpy.mockRestore();
    expect(request).toMatchObject({
      operation: "withdraw_assets",
      amount: "5",
      asset: "USDC",
    });
    await expect(prepare()).resolves.toMatchObject({
      simulationResult: "50000000",
      sharesToBurn: "2.4",
      maxSharesIn: "2.412",
    });
  });

  it("scales the cached position down by the quoted shares", async () => {
    getQueryData.mockImplementation((key: unknown[]) =>
      key[0] === "positions" ? [position] : undefined
    );
    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.withdraw(
        "5",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        "usdc"
      );
    });

    const [write] = positionWrites();
    expect((write![1] as (typeof position)[])[0]).toMatchObject({
      shares: 10 - 2.4,
      deposited: 20 * ((10 - 2.4) / 10),
    });
  });

  it("returns false without a wallet prompt when the quote is rejected", async () => {
    vi.mocked(api.quoteWithdrawAssets).mockRejectedValueOnce(
      new Error("That USDC amount needs more shares")
    );
    const { result } = renderHook(() => useVaultActions());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.withdraw(
        "500",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        "usdc"
      );
    });

    expect(ok).toBe(false);
    expect(api.buildWithdrawAssets).not.toHaveBeenCalled();
    expect(wallet.sign).not.toHaveBeenCalled();
  });

  it("returns false without a wallet prompt when the build is rejected", async () => {
    vi.mocked(api.buildWithdrawAssets).mockRejectedValueOnce(
      new Error("Simulation failed")
    );
    const { result } = renderHook(() => useVaultActions());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.withdraw(
        "5",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        "usdc"
      );
    });

    expect(ok).toBe(false);
    expect(wallet.sign).not.toHaveBeenCalled();
  });
});

describe("useVaultActions — fresh vault state slippage", () => {
  it("computes min_shares_out from live totalAssets/totalShares when omitted", async () => {
    const { result } = renderHook(() => useVaultActions());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.deposit(
        "25",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        true
      );
    });

    expect(ok).toBe(true);
    expect(api.getPublicVaultState).toHaveBeenCalled();
    // 25 * (50/100) * 0.995 = 12.4375
    expect(api.buildDeposit).toHaveBeenCalledWith({
      walletAddress: KEY,
      vaultId: "blend-usdc-fixed",
      amount: "25",
      min_shares_out: "12.4375000",
      riskAcknowledged: true,
    });
  });

  it("computes min_usdc_out from live vault state when omitted", async () => {
    const { result } = renderHook(() => useVaultActions());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.withdraw("10", "blend-usdc-fixed", "USDC");
    });

    expect(ok).toBe(true);
    expect(api.getPublicVaultState).toHaveBeenCalled();
    // 10 * (100/50) = 20 gross. No cached position, so the whole payout is
    // priced as gain: 20 - 10% fee = 18, then the 0.5% haircut -> 17.91.
    expect(api.buildWithdraw).toHaveBeenCalledWith({
      walletAddress: KEY,
      vaultId: "blend-usdc-fixed",
      shares: "10",
      min_usdc_out: "17.9100000",
    });
  });

  it("does not price a withdrawal against another vault's cached position", async () => {
    getQueryData.mockImplementation((key: unknown[]) =>
      key[0] === "positions"
        ? [{ vaultId: "other-vault", shares: 99, deposited: 1, earned: 0 }]
        : undefined
    );
    const { result } = renderHook(() => useVaultActions());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.withdraw("10", "blend-usdc-fixed", "USDC");
    });

    expect(ok).toBe(true);
    expect(api.buildWithdraw).toHaveBeenCalledWith({
      walletAddress: KEY,
      vaultId: "blend-usdc-fixed",
      shares: "10",
      min_usdc_out: "17.9100000",
    });
  });

  it("keeps an explicit minSharesOut override without re-fetching price math", async () => {
    const { result } = renderHook(() => useVaultActions());

    await act(async () => {
      await result.current.deposit(
        "10",
        "blend-usdc-fixed",
        "USDC",
        "9.5",
        true
      );
    });

    expect(api.buildDeposit).toHaveBeenCalledWith({
      walletAddress: KEY,
      vaultId: "blend-usdc-fixed",
      amount: "10",
      min_shares_out: "9.5",
      riskAcknowledged: true,
    });
  });

  it("prices min_usdc_out net of the performance fee using the position basis", async () => {
    // deposited is the position's current value and earned the yield above its
    // cost basis, so the basis is 40 - 6 = 34 over the position's 20 shares.
    getQueryData.mockImplementation((key: unknown[]) =>
      key[0] === "positions"
        ? [
            {
              vaultId: "blend-usdc-fixed",
              shares: 20,
              deposited: 40,
              earned: 6,
              entryTime: 0,
            },
          ]
        : undefined
    );
    const { result } = renderHook(() => useVaultActions());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.withdraw("10", "blend-usdc-fixed", "USDC");
    });

    expect(ok).toBe(true);
    // 20 gross, 34 * 10/20 = 17 basis, 3 gain, 0.3 fee, 19.7 * 0.995 = 19.6015.
    expect(api.buildWithdraw).toHaveBeenCalledWith({
      walletAddress: KEY,
      vaultId: "blend-usdc-fixed",
      shares: "10",
      min_usdc_out: "19.6015000",
    });
  });

  it("falls back to the cached vault state when the fresh read fails", async () => {
    vi.mocked(api.getPublicVaultState).mockRejectedValueOnce(
      new Error("rate limited")
    );
    getQueryData.mockImplementation((key: unknown[]) =>
      key[0] === "vault-state"
        ? {
            protocol: "blend",
            adapterId: "adapter",
            totalShares: 50,
            totalAssets: 100,
            paused: false,
          }
        : undefined
    );
    const { result } = renderHook(() => useVaultActions());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.deposit(
        "25",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        true
      );
    });

    expect(ok).toBe(true);
    expect(api.buildDeposit).toHaveBeenCalledWith({
      walletAddress: KEY,
      vaultId: "blend-usdc-fixed",
      amount: "25",
      min_shares_out: "12.4375000",
      riskAcknowledged: true,
    });
  });

  it("refuses to submit unprotected when no vault state is available at all", async () => {
    vi.mocked(api.getPublicVaultState).mockRejectedValueOnce(
      new Error("rpc down")
    );
    const { result } = renderHook(() => useVaultActions());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.deposit(
        "10",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        true
      );
    });

    expect(ok).toBe(false);
    expect(api.buildDeposit).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts[0]).toMatchObject({
      kind: "error",
      message: "Vault state unavailable",
    });
  });

  describe("when the account check cannot be completed", () => {
    async function depositOnce() {
      const { result } = renderHook(() => useVaultActions());
      let ok: boolean | undefined;
      await act(async () => {
        ok = await result.current.deposit(
          "10",
          "blend-usdc-fixed",
          "USDC",
          undefined,
          true
        );
      });
      return ok;
    }

    function expectNothingWasSigned(ok: boolean | undefined) {
      expect(ok).toBe(false);
      expect(api.addTrustline).not.toHaveBeenCalled();
      expect(api.buildDeposit).not.toHaveBeenCalled();
      expect(wallet.sign).not.toHaveBeenCalled();
      expect(useToastStore.getState().toasts[0]).toMatchObject({
        kind: "error",
        message: "Account check failed",
      });
    }

    it("stops before signing anything when the trustline read throws", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new TypeError("Failed to fetch");
        })
      );
      expectNothingWasSigned(await depositOnce());
    });

    it("stops before signing anything when Horizon answers 503 for the trustline read", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("{}", { status: 503 }))
      );
      expectNothingWasSigned(await depositOnce());
    });

    it.runIf(APP_NETWORK.network === "testnet")(
      "stops before the faucet and before signing when the USDC balance read fails",
      async () => {
        vi.stubGlobal(
          "fetch",
          vi
            .fn()
            .mockResolvedValueOnce(bothTrustlinesHorizonResponse())
            .mockResolvedValueOnce(new Response("{}", { status: 500 }))
        );
        const ok = await depositOnce();
        expectNothingWasSigned(ok);
        // Only the two Horizon reads happened; the faucet was never called.
        expect(fetch).toHaveBeenCalledTimes(2);
      }
    );
  });
});

describe("useVaultActions — transaction review before signing", () => {
  const review = () => useTransactionReviewStore.getState();

  beforeEach(() => {
    // These tests play the user themselves.
    stopReviewResponder();
    vi.mocked(api.buildDeposit).mockResolvedValue({
      xdr: "DEPOSIT_XDR",
      fee: "125000",
      simulationResult: "95000000",
    } as never);
  });

  it("holds the wallet prompt until the user confirms the simulated result", async () => {
    const { result } = renderHook(() => useVaultActions());

    let outcome!: Promise<boolean>;
    await act(async () => {
      outcome = result.current.deposit(
        "10",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        true
      );
      await vi.waitFor(() => expect(review().status).toBe("ready"));
    });

    expect(review().request).toMatchObject({
      operation: "deposit",
      amount: "10",
      asset: "USDC",
    });
    expect(review().built).toMatchObject({
      fee: "125000",
      simulationResult: "95000000",
    });
    expect(wallet.sign).not.toHaveBeenCalled();

    await act(async () => {
      review().confirm();
      await outcome;
    });

    expect(await outcome).toBe(true);
    expect(wallet.sign).toHaveBeenCalledTimes(1);
  });

  it("never opens the wallet when the user cancels the review", async () => {
    const { result } = renderHook(() => useVaultActions());

    let outcome!: Promise<boolean>;
    await act(async () => {
      outcome = result.current.deposit(
        "10",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        true
      );
      await vi.waitFor(() => expect(review().status).toBe("ready"));
      review().cancel();
      await outcome;
    });

    expect(await outcome).toBe(false);
    expect(wallet.sign).not.toHaveBeenCalled();
    expect(api.submitTx).not.toHaveBeenCalled();
    expect(review().request).toBeNull();
  });

  it("keeps a failed simulation on screen and signs the retried one", async () => {
    vi.mocked(api.buildDeposit).mockRejectedValueOnce(
      new Error("Simulation failed")
    );
    const { result } = renderHook(() => useVaultActions());

    let outcome!: Promise<boolean>;
    await act(async () => {
      outcome = result.current.deposit(
        "10",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        true
      );
      await vi.waitFor(() => expect(review().status).toBe("failed"));
    });

    expect(review().error).toEqual(expect.any(String));
    expect(wallet.sign).not.toHaveBeenCalled();

    // The retry simulates again and the quote has moved.
    vi.mocked(api.buildDeposit).mockResolvedValueOnce({
      xdr: "DEPOSIT_XDR_2",
      fee: "130000",
      simulationResult: "94000000",
    } as never);
    await act(async () => {
      review().retry();
      await vi.waitFor(() => expect(review().status).toBe("ready"));
    });
    expect(review().built).toMatchObject({ simulationResult: "94000000" });

    await act(async () => {
      review().confirm();
      await outcome;
    });

    expect(await outcome).toBe(true);
    expect(api.buildDeposit).toHaveBeenCalledTimes(2);
    expect(wallet.sign).toHaveBeenCalledTimes(1);
  });

  it("reviews a withdrawal the same way", async () => {
    vi.mocked(api.buildWithdraw).mockResolvedValueOnce({
      xdr: "WITHDRAW_XDR",
      fee: "125000",
      simulationResult: "49500000",
    } as never);
    const { result } = renderHook(() => useVaultActions());

    let outcome!: Promise<boolean>;
    await act(async () => {
      outcome = result.current.withdraw("5", "blend-usdc-fixed", "USDC");
      await vi.waitFor(() => expect(review().status).toBe("ready"));
    });

    expect(review().request).toMatchObject({
      operation: "withdraw",
      amount: "5",
    });
    expect(review().built).toMatchObject({ simulationResult: "49500000" });

    await act(async () => {
      review().cancel();
      await outcome;
    });

    expect(await outcome).toBe(false);
    expect(wallet.sign).not.toHaveBeenCalled();
  });
});

describe("useVaultActions — rebuilding a rejected transaction (#1648)", () => {
  const rejection = (code: string) =>
    Object.assign(new Error("rejected"), { code });

  // Every signature carries the XDR it signed, so a stale XDR that was signed
  // or submitted a second time is visible in the calls.
  function signWithXdr() {
    vi.mocked(wallet.sign).mockImplementation(
      async (xdr: string) => `SIGNED:${xdr}`
    );
  }

  afterEach(() => {
    vi.mocked(wallet.sign).mockImplementation(async () => "SIGNED_XDR");
  });

  it.each(["TX_EXPIRED", "TX_STALE", "TX_FEE_TOO_LOW"])(
    "rebuilds a deposit rejected with %s and never resubmits the old XDR",
    async (code) => {
      signWithXdr();
      vi.mocked(api.buildDeposit)
        .mockResolvedValueOnce({ xdr: "DEPOSIT_XDR_1" } as never)
        .mockResolvedValueOnce({ xdr: "DEPOSIT_XDR_2" } as never);
      vi.mocked(api.submitTx)
        .mockRejectedValueOnce(rejection(code))
        .mockResolvedValueOnce({ hash: "TX_HASH" } as never);

      const { result } = renderHook(() => useVaultActions());
      let ok: boolean | undefined;
      await act(async () => {
        ok = await result.current.deposit(
          "10",
          "blend-usdc-fixed",
          "USDC",
          undefined,
          true
        );
      });

      expect(ok).toBe(true);
      // A fresh build each time, each signed once, each submitted once.
      expect(api.buildDeposit).toHaveBeenCalledTimes(2);
      expect(vi.mocked(wallet.sign).mock.calls.map((c) => c[0])).toEqual([
        "DEPOSIT_XDR_1",
        "DEPOSIT_XDR_2",
      ]);
      expect(vi.mocked(api.submitTx).mock.calls.map((c) => c[0])).toEqual([
        { xdr: "SIGNED:DEPOSIT_XDR_1" },
        { xdr: "SIGNED:DEPOSIT_XDR_2" },
      ]);
    }
  );

  it("rebuilds a withdrawal after a rejected submission", async () => {
    signWithXdr();
    vi.mocked(api.buildWithdraw)
      .mockResolvedValueOnce({ xdr: "WITHDRAW_XDR_1" } as never)
      .mockResolvedValueOnce({ xdr: "WITHDRAW_XDR_2" } as never);
    vi.mocked(api.submitTx)
      .mockRejectedValueOnce(rejection("TX_EXPIRED"))
      .mockResolvedValueOnce({ hash: "TX_HASH" } as never);

    const { result } = renderHook(() => useVaultActions());
    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.withdraw("5", "blend-usdc-fixed", "USDC", "1");
    });

    expect(ok).toBe(true);
    expect(api.buildWithdraw).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.submitTx).mock.calls.map((c) => c[0])).toEqual([
      { xdr: "SIGNED:WITHDRAW_XDR_1" },
      { xdr: "SIGNED:WITHDRAW_XDR_2" },
    ]);
  });

  it("tells the user why the transaction is being rebuilt", async () => {
    vi.mocked(api.submitTx)
      .mockRejectedValueOnce(rejection("TX_EXPIRED"))
      .mockResolvedValueOnce({ hash: "TX_HASH" } as never);

    const { result } = renderHook(() => useVaultActions());
    await act(async () => {
      await result.current.deposit(
        "10",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        true
      );
    });

    expect(useToastStore.getState().toasts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "error",
          message: "errors.txExpired",
        }),
      ])
    );
  });

  it("stops rebuilding after repeated rejections and reports the failure", async () => {
    vi.mocked(api.submitTx)
      .mockRejectedValueOnce(rejection("TX_STALE"))
      .mockRejectedValueOnce(rejection("TX_STALE"))
      .mockRejectedValueOnce(rejection("TX_STALE"));

    const { result } = renderHook(() => useVaultActions());
    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.deposit(
        "10",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        true
      );
    });

    expect(ok).toBe(false);
    // The first build plus two rebuilds.
    expect(api.buildDeposit).toHaveBeenCalledTimes(3);
    expect(api.submitTx).toHaveBeenCalledTimes(3);
  });

  it.each(["TX_NO_XLM", "TX_FAILED"])(
    "does not rebuild when the rejection is %s",
    async (code) => {
      vi.mocked(api.submitTx).mockRejectedValueOnce(rejection(code));

      const { result } = renderHook(() => useVaultActions());
      let ok: boolean | undefined;
      await act(async () => {
        ok = await result.current.deposit(
          "10",
          "blend-usdc-fixed",
          "USDC",
          undefined,
          true
        );
      });

      expect(ok).toBe(false);
      expect(api.buildDeposit).toHaveBeenCalledTimes(1);
      expect(api.submitTx).toHaveBeenCalledTimes(1);
    }
  );
});
