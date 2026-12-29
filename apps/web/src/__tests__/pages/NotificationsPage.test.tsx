import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Notification } from "@meridian/stellar-sdk-helpers";
import {
  NotificationsPage,
  groupNotificationsByDay,
} from "../../pages/NotificationsPage";
import {
  NOTIFICATION_STORAGE_KEY,
  useNotificationsStore,
} from "../../store/notifications";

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

function notification(
  overrides: Partial<Notification> & Pick<Notification, "id">
): Notification {
  return {
    kind: "deposit_confirmed",
    severity: "info",
    audience: "account",
    vaultId: "meridian-usdc",
    ledger: 120,
    timestamp: "2026-12-18T12:00:00.000Z",
    txHash: "tx",
    data: {},
    ...overrides,
  };
}

afterEach(() => {
  useNotificationsStore.setState({ accounts: {}, muted: {} });
  localStorage.removeItem(NOTIFICATION_STORAGE_KEY);
});

describe("notifications page", () => {
  it("groups items by date, newest day first", () => {
    const groups = groupNotificationsByDay(
      [
        notification({
          id: "older",
          timestamp: "2026-12-17T08:00:00.000Z",
        }),
        notification({
          id: "newer",
          timestamp: "2026-12-18T08:00:00.000Z",
        }),
        notification({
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

  it("combines kind and read-state filters", () => {
    useNotificationsStore.setState({
      accounts: {
        anonymous: {
          items: [
            notification({ id: "deposit" }),
            notification({
              id: "paused",
              kind: "vault_paused",
              severity: "critical",
              audience: "all",
            }),
          ],
          readIds: ["paused"],
          cursor: 120,
        },
      },
    });
    render(<NotificationsPage />);

    fireEvent.change(screen.getByLabelText("notifications.page.kind"), {
      target: { value: "vault_paused" },
    });
    fireEvent.change(screen.getByLabelText("notifications.page.readState"), {
      target: { value: "read" },
    });

    expect(
      screen.getByRole("heading", { name: "notifications.kinds.vault_paused" })
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", {
        name: "notifications.kinds.deposit_confirmed",
      })
    ).toBeNull();
  });

  it("persists mute preferences and keeps critical kinds enabled", () => {
    render(<NotificationsPage />);

    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "notifications.kinds.adapter_changed",
      })
    );
    expect(useNotificationsStore.getState().muted.anonymous).toEqual([
      "adapter_changed",
    ]);

    const vaultPaused = screen.getByRole("checkbox", {
      name: /notifications\.kinds\.vault_paused/,
    }) as HTMLInputElement;
    expect(vaultPaused.disabled).toBe(true);
    expect(vaultPaused.checked).toBe(false);
    expect(screen.getAllByText("notifications.page.alwaysOn")).toHaveLength(2);
    expect(localStorage.getItem(NOTIFICATION_STORAGE_KEY)).toContain(
      '"muted":{"anonymous":["adapter_changed"]}'
    );
  });

  it("ignores attempts to mute the critical kinds in the store", () => {
    useNotificationsStore.getState().setMuted(null, "vault_paused", true);
    useNotificationsStore.getState().setMuted(null, "admin_changed", true);

    expect(useNotificationsStore.getState().muted.anonymous).toBeUndefined();
  });

  it("stores muted kinds as read on ingest and on mute, keeping them listed", () => {
    const adapterEvent = notification({
      id: "adapter-event",
      kind: "adapter_changed",
      ledger: 120,
    });
    useNotificationsStore.getState().ingest(null, [adapterEvent], {
      markRead: false,
    });
    expect(useNotificationsStore.getState().accounts.anonymous.readIds).toEqual(
      []
    );

    useNotificationsStore.getState().setMuted(null, "adapter_changed", true);
    expect(useNotificationsStore.getState().accounts.anonymous.readIds).toEqual(
      ["adapter-event"]
    );

    useNotificationsStore.getState().ingest(
      null,
      [
        notification({
          id: "adapter-event-2",
          kind: "adapter_changed",
          ledger: 121,
        }),
      ],
      { markRead: false }
    );
    const bucket = useNotificationsStore.getState().accounts.anonymous;
    expect(bucket.items.map((item) => item.id)).toContain("adapter-event-2");
    expect(bucket.readIds).toContain("adapter-event-2");
  });

  it("migrates version-one notification state without dropping existing items", async () => {
    const existing = notification({ id: "existing" });
    localStorage.setItem(
      NOTIFICATION_STORAGE_KEY,
      JSON.stringify({
        state: {
          accounts: {
            anonymous: { items: [existing], readIds: [], cursor: 120 },
          },
        },
        version: 1,
      })
    );

    await useNotificationsStore.persist.rehydrate();

    expect(useNotificationsStore.getState().accounts.anonymous).toEqual({
      items: [existing],
      readIds: [],
      cursor: 120,
    });
    expect(useNotificationsStore.getState().muted).toEqual({});
  });
});
