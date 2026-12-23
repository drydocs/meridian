import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import type { ReactNode } from "react";
import {
  RECONCILE_INTERVAL_MS,
  RECONCILE_MAX_DURATION_MS,
  useActivityReconciler,
} from "../../hooks/useActivityReconciler";
import { STALE_PENDING_MS, useActivityStore } from "../../store/activity";
import { useWalletStore } from "../../store/wallet";
import { api } from "../../lib/api";
import en from "../../../messages/en.json";

const KEY = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const HASH = "a".repeat(64);

function createWrapper(queryClient: QueryClient) {
  const i18n = createInstance();
  void i18n.init({
    resources: { en: { translation: en } },
    lng: "en",
    fallbackLng: "en",
    initAsync: false,
    interpolation: { escapeValue: false },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>{children}</I18nextProvider>
      </QueryClientProvider>
    );
  };
}

describe("useActivityReconciler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    useActivityStore.setState({ activities: [], latestReceipt: null });
    useWalletStore.setState({ publicKey: KEY, connected: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("flips a submitted activity to confirmed on SUCCESS and invalidates vaults & positions", async () => {
    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const getTxStatusSpy = vi
      .spyOn(api, "getTxStatus")
      .mockResolvedValueOnce({ status: "NOT_FOUND", hash: HASH })
      .mockResolvedValueOnce({ status: "SUCCESS", hash: HASH });

    useActivityStore.setState({
      activities: [
        {
          id: "sub-1",
          action: "deposit",
          amount: "10",
          asset: "USDC",
          vaultId: "meridian-usdc",
          publicKey: KEY,
          timestamp: new Date().toISOString(),
          status: "submitted",
          transactionHash: HASH,
        },
      ],
    });

    renderHook(() => useActivityReconciler(), {
      wrapper: createWrapper(queryClient),
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECONCILE_INTERVAL_MS);
    });
    expect(getTxStatusSpy).toHaveBeenCalledTimes(1);
    expect(useActivityStore.getState().activities[0]?.status).toBe("submitted");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECONCILE_INTERVAL_MS);
    });
    expect(getTxStatusSpy).toHaveBeenCalledTimes(2);
    expect(useActivityStore.getState().activities[0]?.status).toBe("confirmed");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["vaults"] });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["positions", KEY],
    });
  });

  it("flips a submitted activity to failed on FAILED", async () => {
    const queryClient = new QueryClient();
    vi.spyOn(api, "getTxStatus").mockResolvedValueOnce({
      status: "FAILED",
      hash: HASH,
    });

    useActivityStore.setState({
      activities: [
        {
          id: "sub-2",
          action: "withdraw",
          amount: "5",
          asset: "USDC",
          vaultId: "meridian-usdc",
          publicKey: KEY,
          timestamp: new Date().toISOString(),
          status: "submitted",
          transactionHash: HASH,
        },
      ],
    });

    renderHook(() => useActivityReconciler(), {
      wrapper: createWrapper(queryClient),
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECONCILE_INTERVAL_MS);
    });

    expect(useActivityStore.getState().activities[0]?.status).toBe("failed");
  });

  it("keeps submitted status and sets transactionOutcomeUnknown message after 5 minutes", async () => {
    const queryClient = new QueryClient();
    vi.spyOn(api, "getTxStatus").mockResolvedValue({
      status: "NOT_FOUND",
      hash: HASH,
    });

    useActivityStore.setState({
      activities: [
        {
          id: "sub-3",
          action: "deposit",
          amount: "15",
          asset: "USDC",
          vaultId: "meridian-usdc",
          publicKey: KEY,
          timestamp: new Date().toISOString(),
          status: "submitted",
          transactionHash: HASH,
        },
      ],
    });

    renderHook(() => useActivityReconciler(), {
      wrapper: createWrapper(queryClient),
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECONCILE_MAX_DURATION_MS);
    });

    const item = useActivityStore.getState().activities[0];
    expect(item?.status).toBe("submitted");
    expect(item?.error).toContain(HASH);
  });

  it("reconciles stale pending entries without a hash on mount", () => {
    const queryClient = new QueryClient();
    const staleTs = new Date(
      Date.now() - STALE_PENDING_MS - 5_000
    ).toISOString();

    useActivityStore.setState({
      activities: [
        {
          id: "stale-1",
          action: "deposit",
          amount: "5",
          asset: "USDC",
          vaultId: "meridian-usdc",
          publicKey: KEY,
          timestamp: staleTs,
          status: "pending",
        },
      ],
    });

    renderHook(() => useActivityReconciler(), {
      wrapper: createWrapper(queryClient),
    });

    const item = useActivityStore.getState().activities[0];
    expect(item?.status).toBe("failed");
    expect(item?.error).toBe(en.activity.didNotFinish);
  });
});
