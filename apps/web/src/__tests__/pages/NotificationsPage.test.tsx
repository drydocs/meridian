import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { VaultEvent } from "@meridian/stellar-sdk-helpers";
import { NotificationsPage, groupNotificationsByDay } from "../../pages/NotificationsPage";
import {
  useNotificationStore,
  type StoredNotification,
} from "../../store/notifications";

const mocks = vi.hoisted(() => ({
  getVaultEvents: vi.fn(),
}));

vi.mock("../../lib/api", () => ({
  api: { getVaultEvents: mocks.getVaultEvents },
}));
vi.mock("../../hooks/useVaults", () => ({
  useVaults: () => ({
    data: {
      vaults: [
        {
          id: "meridian-usdc",
          protocol: "meridian",
          label: "USDC Vault",
        },
      ],
    },
    isLoading: false,
    isError: false,
  }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

const initialPage = {
  vaultId: "meridian-usdc",
  startLedger: 100,
  endLedger: 200,
  events: [] as VaultEvent[],
};

function storedNotification(
  overrides: Partial<StoredNotification> & Pick<StoredNotification, "id">
): StoredNotification {
  return {
    kind: "deposit_confirmed",
    severity: "info",
    audience: "account",
    vaultId: "meridian-usdc",
    ledger: 120,
    timestamp: "2026-12-18T12:00:00.000Z",
    txHash: "tx",
    data: {},
    read: false,
    ...overrides,
  };
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return {
    ...render(
      <QueryClientProvider client={queryClient}>
        <NotificationsPage />
      </QueryClientProvider>
    ),
    queryClient,
  };
}

afterEach(() => {
  useNotificationStore.setState({
    notifications: [],
    oldestLedgerByVault: {},
    muted: {},
  });
  localStorage.removeItem("meridian-notifications");
  mocks.getVaultEvents.mockReset();
});

describe("notifications page", () => {
  it("groups items by date, newest day first", () => {
    const groups = groupNotificationsByDay(
      [
        storedNotification({
          id: "older",
          timestamp: "2026-12-17T08:00:00.000Z",
        }),
        storedNotification({
          id: "newer",
          timestamp: "2026-12-18T08:00:00.000Z",
        }),
        storedNotification({
          id: "same-day",
          timestamp: "2026-12-18T07:00:00.000Z",
        }),
      ],
      "en"
    );

    expect(groups).toHaveLength(2);
    expect(groups[0].items.map((item) => item.id)).toEqual([
      "newer",
      "same-day",
    ]);
    expect(groups[1].items.map((item) => item.id)).toEqual(["older"]);
  });

  it("combines kind and read-state filters", async () => {
    useNotificationStore.setState({
      notifications: [
        storedNotification({ id: "deposit" }),
        storedNotification({
          id: "paused",
          kind: "vault_paused",
          severity: "critical",
          audience: "all",
          read: true,
        }),
      ],
      oldestLedgerByVault: { "meridian-usdc": 1 },
    });
    mocks.getVaultEvents.mockResolvedValue(initialPage);
    const { queryClient } = renderPage();

    const kind = await screen.findByLabelText("notifications.page.kind");
    fireEvent.change(kind, { target: { value: "vault_paused" } });
    const readState = screen.getByLabelText("notifications.page.readState");
    fireEvent.change(readState, { target: { value: "read" } });

    expect(
      await screen.findByText("notifications.kinds.vault_paused")
    ).toBeTruthy();
    expect(screen.queryByText("notifications.kinds.deposit_confirmed")).toBeNull();
    queryClient.clear();
  });

  it("persists mute preferences and keeps critical kinds enabled", async () => {
    mocks.getVaultEvents.mockResolvedValue(initialPage);
    const { queryClient } = renderPage();

    const adapterChanged = await screen.findByRole("checkbox", {
      name: "notifications.kinds.adapter_changed",
    });
    fireEvent.click(adapterChanged);
    expect(useNotificationStore.getState().muted[""]).toContain(
      "adapter_changed"
    );

    const vaultPaused = screen.getByRole("checkbox", {
      name: /notifications\.kinds\.vault_paused/,
    }) as HTMLInputElement;
    expect(vaultPaused.disabled).toBe(true);
    expect(vaultPaused.checked).toBe(false);
    expect(screen.getAllByText("notifications.page.alwaysOn")).toHaveLength(2);
    expect(localStorage.getItem("meridian-notifications")).toContain(
      '"muted":{"":["adapter_changed"]}'
    );

    useNotificationStore
      .getState()
      .setMuted("account-a", "adapter_changed", true);
    useNotificationStore
      .getState()
      .setMuted("account-b", "adapter_changed", false);
    expect(useNotificationStore.getState().muted["account-a"]).toEqual([
      "adapter_changed",
    ]);
    expect(useNotificationStore.getState().muted["account-b"]).toEqual([]);
    queryClient.clear();
  });

  it("ingests muted kinds as read while preserving them in the notification list", () => {
    useNotificationStore.getState().setMuted(null, "adapter_changed", true);
    useNotificationStore.getState().ingest(
      [
        {
          id: "adapter-event",
          type: "adapter_changed",
          newAdapter: "adapter",
          ledgerSequence: 120,
          transactionHash: "tx-adapter",
          timestamp: new Date("2026-12-18T12:00:00.000Z"),
        },
      ],
      "meridian-usdc",
      null,
      100
    );

    expect(useNotificationStore.getState().notifications).toMatchObject([
      { id: "adapter-event", kind: "adapter_changed", read: true },
    ]);
  });

  it("migrates version-one notification state without dropping existing items", async () => {
    const existing = storedNotification({ id: "existing" });
    localStorage.setItem(
      "meridian-notifications",
      JSON.stringify({
        state: {
          notifications: [existing],
          oldestLedgerByVault: { "meridian-usdc": 80 },
        },
        version: 1,
      })
    );

    await useNotificationStore.persist.rehydrate();

    expect(useNotificationStore.getState().notifications).toEqual([existing]);
    expect(useNotificationStore.getState().oldestLedgerByVault).toEqual({
      "meridian-usdc": 80,
    });
    expect(useNotificationStore.getState().muted).toEqual({});
  });

  it("loads an older ledger window once and stores its notifications as read", async () => {
    const oldEvent: VaultEvent = {
      id: "event-old",
      type: "paused",
      paused: true,
      ledgerSequence: 80,
      transactionHash: "tx-old",
      timestamp: new Date("2026-12-10T12:00:00.000Z"),
    };
    useNotificationStore.setState({
      notifications: [],
      oldestLedgerByVault: { "meridian-usdc": 100 },
    });
    mocks.getVaultEvents.mockImplementation(
      (_vaultId: string, beforeLedger?: number) =>
        Promise.resolve(
          beforeLedger === undefined
            ? initialPage
            : {
                vaultId: "meridian-usdc",
                startLedger: 1,
                endLedger: 99,
                events: [oldEvent, oldEvent],
              }
        )
    );
    const { queryClient } = renderPage();

    fireEvent.click(
      await screen.findByRole("button", {
        name: "notifications.page.loadOlder",
      })
    );

    expect(
      await screen.findByText("notifications.kinds.vault_paused")
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        useNotificationStore
          .getState()
          .notifications.find((item) => item.id === "event-old")?.read
      ).toBe(true);
    });
    expect(
      useNotificationStore
        .getState()
        .notifications.filter((item) => item.id === "event-old")
    ).toHaveLength(1);
    expect(mocks.getVaultEvents).toHaveBeenCalledWith(
      "meridian-usdc",
      100
    );
    queryClient.clear();
  });
});
