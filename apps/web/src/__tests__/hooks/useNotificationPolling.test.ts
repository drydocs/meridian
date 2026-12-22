import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  NOTIFICATION_BACKOFF_INTERVAL_MS,
  NOTIFICATION_POLL_INTERVAL_MS,
  useNotificationPolling,
} from "../../hooks/useNotificationPolling";
import { ApiRequestError, type SerializedVaultEvent } from "../../lib/api";
import { useWalletStore } from "../../store/wallet";
import {
  ANONYMOUS_ACCOUNT,
  useNotificationsStore,
} from "../../store/notifications";
import { useToastStore } from "../../store/toast";

const ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const { vaultsState } = vi.hoisted(() => ({
  vaultsState: {
    vaults: [{ id: "meridian-usdc" }],
  },
}));

vi.mock("../../hooks/useVaults", () => ({
  useVaults: () => ({
    data: { vaults: vaultsState.vaults, recommendedVaultId: "meridian-usdc" },
  }),
}));

vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getVaultEvents: vi.fn(),
    },
  };
});

import { api } from "../../lib/api";

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

function makePausedEvent(id: string, ledger: number): SerializedVaultEvent {
  return {
    id,
    type: "paused",
    paused: true,
    ledgerSequence: ledger,
    transactionHash: `tx-${id}`,
    timestamp: "2026-12-19T00:00:00.000Z",
  };
}

function makeDepositEvent(
  id: string,
  ledger: number,
  caller: string
): SerializedVaultEvent {
  return {
    id,
    type: "deposit",
    caller,
    amount: "10000000",
    adapterSharesCredited: "10000000",
    sharesMinted: "10000000",
    ledgerSequence: ledger,
    transactionHash: `tx-${id}`,
    timestamp: "2026-12-19T00:01:00.000Z",
  };
}

async function flushAsync() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeAll(async () => {
  // Preload the workspace helper module before fake timers are installed so
  // the hook's lazy dynamic import resolves within a single microtask tick.
  await import("@meridian/stellar-sdk-helpers");
});

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  vaultsState.vaults = [{ id: "meridian-usdc" }];
  useNotificationsStore.setState({ accounts: {} });
  useToastStore.setState({ toasts: [] });
  useWalletStore.setState({
    publicKey: null,
    connected: false,
    network: "testnet",
  });
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
  vi.resetAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useNotificationPolling", () => {
  it("polls once a minute while visible, pauses when hidden, and polls immediately on becoming visible", async () => {
    vi.mocked(api.getVaultEvents).mockResolvedValue({ events: [] });

    const { unmount } = renderHook(() => useNotificationPolling());
    await flushAsync();
    expect(api.getVaultEvents).toHaveBeenCalledTimes(1);

    // 59s elapsed -> still 1 call
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTIFICATION_POLL_INTERVAL_MS - 1);
    });
    expect(api.getVaultEvents).toHaveBeenCalledTimes(1);

    // 60s elapsed -> 2nd call
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(api.getVaultEvents).toHaveBeenCalledTimes(2);

    // Hide tab -> no polling even after several minutes
    act(() => {
      setVisibility("hidden");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTIFICATION_POLL_INTERVAL_MS * 5);
    });
    expect(api.getVaultEvents).toHaveBeenCalledTimes(2);

    // Become visible again -> polls immediately
    act(() => {
      setVisibility("visible");
    });
    await flushAsync();
    expect(api.getVaultEvents).toHaveBeenCalledTimes(3);

    unmount();
  });

  it("ingests first-run items as read and sets the cursor without fromLedger", async () => {
    vi.mocked(api.getVaultEvents).mockResolvedValueOnce({
      events: [makePausedEvent("evt-old-1", 100)],
    });

    const { unmount } = renderHook(() => useNotificationPolling());
    await flushAsync();

    expect(api.getVaultEvents).toHaveBeenCalledWith({
      vaultId: "meridian-usdc",
    });

    const bucket = useNotificationsStore.getState().accounts[ANONYMOUS_ACCOUNT];
    expect(bucket?.items).toHaveLength(1);
    expect(bucket?.items[0]?.kind).toBe("vault_paused");
    expect(bucket?.cursor).toBe(100);
    expect(useNotificationsStore.getState().unreadCount(null)).toBe(0);

    unmount();
  });

  it("produces one unread notification for a later event and no duplicate on the next poll", async () => {
    // First run seeds history as read and sets cursor to 100.
    vi.mocked(api.getVaultEvents)
      .mockResolvedValueOnce({
        events: [makePausedEvent("evt-100", 100)],
      })
      // Second poll returns a new event at ledger 105 (and repeats 100).
      .mockResolvedValueOnce({
        events: [
          makePausedEvent("evt-100", 100),
          makePausedEvent("evt-105", 105),
        ],
      })
      // Third poll repeats 105.
      .mockResolvedValueOnce({
        events: [makePausedEvent("evt-105", 105)],
      });

    const { unmount } = renderHook(() => useNotificationPolling());
    await flushAsync();
    expect(useNotificationsStore.getState().unreadCount(null)).toBe(0);

    // Second poll (60s later) sends fromLedger=100
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTIFICATION_POLL_INTERVAL_MS);
    });
    expect(api.getVaultEvents).toHaveBeenNthCalledWith(2, {
      vaultId: "meridian-usdc",
      fromLedger: 100,
    });
    expect(useNotificationsStore.getState().unreadCount(null)).toBe(1);
    expect(
      useNotificationsStore.getState().accounts[ANONYMOUS_ACCOUNT]?.items
    ).toHaveLength(2);
    expect(
      useNotificationsStore.getState().accounts[ANONYMOUS_ACCOUNT]?.cursor
    ).toBe(105);

    // Third poll repeats evt-105 -> still 2 items and 1 unread (no duplicate)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTIFICATION_POLL_INTERVAL_MS);
    });
    expect(api.getVaultEvents).toHaveBeenNthCalledWith(3, {
      vaultId: "meridian-usdc",
      fromLedger: 105,
    });
    expect(
      useNotificationsStore.getState().accounts[ANONYMOUS_ACCOUNT]?.items
    ).toHaveLength(2);
    expect(useNotificationsStore.getState().unreadCount(null)).toBe(1);

    unmount();
  });

  it("makes a second account-scoped call when a wallet is connected", async () => {
    useWalletStore.setState({
      publicKey: ACCOUNT,
      connected: true,
      network: "testnet",
    });
    // Pre-seed cursor so the next event is treated as unread.
    useNotificationsStore.getState().ingest(ACCOUNT, [], { cursor: 50 });

    vi.mocked(api.getVaultEvents)
      .mockResolvedValueOnce({ events: [] })
      .mockResolvedValueOnce({
        events: [makeDepositEvent("dep-60", 60, ACCOUNT)],
      });

    const { unmount } = renderHook(() => useNotificationPolling());
    await flushAsync();

    expect(api.getVaultEvents).toHaveBeenCalledTimes(2);
    expect(api.getVaultEvents).toHaveBeenNthCalledWith(1, {
      vaultId: "meridian-usdc",
      fromLedger: 50,
    });
    expect(api.getVaultEvents).toHaveBeenNthCalledWith(2, {
      vaultId: "meridian-usdc",
      fromLedger: 50,
      account: ACCOUNT,
    });

    const bucket = useNotificationsStore.getState().accounts[ACCOUNT];
    expect(bucket?.items).toHaveLength(1);
    expect(bucket?.items[0]?.kind).toBe("deposit_confirmed");
    expect(useNotificationsStore.getState().unreadCount(ACCOUNT)).toBe(1);

    unmount();
  });

  it("backs off to 5 minutes after 3 consecutive failures, never shows a toast, and restores 60s on success", async () => {
    const serverError = new ApiRequestError("Server error", {
      method: "GET",
      path: "/api/v1/vaults",
      status: 503,
      category: "http_server_error",
    });

    vi.mocked(api.getVaultEvents)
      .mockRejectedValueOnce(serverError) // failure 1 -> 60s
      .mockRejectedValueOnce(serverError) // failure 2 -> 60s
      .mockRejectedValueOnce(serverError) // failure 3 -> 5m backoff
      .mockResolvedValueOnce({ events: [] }) // success -> restores 60s
      .mockResolvedValueOnce({ events: [] });

    const { unmount } = renderHook(() => useNotificationPolling());
    await flushAsync();
    expect(api.getVaultEvents).toHaveBeenCalledTimes(1);

    // Failure 2 at +60s
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTIFICATION_POLL_INTERVAL_MS);
    });
    expect(api.getVaultEvents).toHaveBeenCalledTimes(2);

    // Failure 3 at +60s
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTIFICATION_POLL_INTERVAL_MS);
    });
    expect(api.getVaultEvents).toHaveBeenCalledTimes(3);
    expect(useToastStore.getState().toasts).toHaveLength(0);

    // Now backed off to 5 minutes: advancing 60s must NOT trigger a poll.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTIFICATION_POLL_INTERVAL_MS);
    });
    expect(api.getVaultEvents).toHaveBeenCalledTimes(3);

    // Advancing the remaining 4 minutes triggers the 4th call (which succeeds).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        NOTIFICATION_BACKOFF_INTERVAL_MS - NOTIFICATION_POLL_INTERVAL_MS
      );
    });
    expect(api.getVaultEvents).toHaveBeenCalledTimes(4);

    // After success, cadence is restored to 60s.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTIFICATION_POLL_INTERVAL_MS);
    });
    expect(api.getVaultEvents).toHaveBeenCalledTimes(5);
    expect(useToastStore.getState().toasts).toHaveLength(0);

    unmount();
  });

  it("stops polling completely without error or toast when the events view returns 404", async () => {
    const notFound = new ApiRequestError("Not found", {
      method: "GET",
      path: "/api/v1/vaults",
      status: 404,
      category: "http_client_error",
    });
    vi.mocked(api.getVaultEvents).mockRejectedValue(notFound);

    const { unmount } = renderHook(() => useNotificationPolling());
    await flushAsync();
    expect(api.getVaultEvents).toHaveBeenCalledTimes(1);
    expect(useToastStore.getState().toasts).toHaveLength(0);

    // Advancing timers does not poll again.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTIFICATION_BACKOFF_INTERVAL_MS * 2);
    });
    expect(api.getVaultEvents).toHaveBeenCalledTimes(1);

    // Visibility toggle does not restart polling either.
    act(() => {
      setVisibility("hidden");
      setVisibility("visible");
    });
    await flushAsync();
    expect(api.getVaultEvents).toHaveBeenCalledTimes(1);
    expect(useToastStore.getState().toasts).toHaveLength(0);

    unmount();
  });

  it("keeps polling the other vaults when one vault returns 404", async () => {
    vaultsState.vaults = [{ id: "vault-a" }, { id: "vault-b" }];
    const notFound = new ApiRequestError("Not found", {
      method: "GET",
      path: "/api/v1/vaults/vault-a/events",
      status: 404,
      category: "http_client_error",
    });
    vi.mocked(api.getVaultEvents).mockImplementation(async ({ vaultId }) => {
      if (vaultId === "vault-a") throw notFound;
      return { events: [] };
    });

    const { unmount } = renderHook(() => useNotificationPolling());
    await flushAsync();
    expect(api.getVaultEvents).toHaveBeenCalledTimes(2);

    // The next poll skips vault-a and still polls vault-b.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTIFICATION_POLL_INTERVAL_MS);
    });
    expect(api.getVaultEvents).toHaveBeenCalledTimes(3);
    expect(api.getVaultEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ vaultId: "vault-b" })
    );

    unmount();
  });
});
