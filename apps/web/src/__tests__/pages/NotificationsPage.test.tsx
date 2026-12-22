import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Notification } from "@meridian/stellar-sdk-helpers";
import {
  NotificationsPage,
  groupNotificationsByDay,
} from "../../pages/NotificationsPage";
import { useNotificationsStore } from "../../store/notifications";

const ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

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
vi.mock("../../store/wallet", () => ({
  useWalletStore: () => ({ connected: true, publicKey: ACCOUNT }),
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

function seed(items: Notification[], readIds: string[] = []) {
  useNotificationsStore.setState({
    accounts: {
      [ACCOUNT]: { items, readIds, cursor: 120 },
    },
  });
}

afterEach(() => {
  useNotificationsStore.setState({ accounts: {} });
  localStorage.removeItem("meridian-notifications");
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

  it("combines kind and read-state filters over the shared store", () => {
    seed(
      [
        notification({ id: "deposit" }),
        notification({
          id: "paused",
          kind: "vault_paused",
          severity: "critical",
          audience: "all",
        }),
      ],
      ["paused"]
    );
    render(<NotificationsPage />);

    fireEvent.change(screen.getByLabelText("notifications.page.kind"), {
      target: { value: "vault_paused" },
    });
    expect(
      screen.getByRole("heading", { name: "notifications.kinds.vault_paused" })
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", {
        name: "notifications.kinds.deposit_confirmed",
      })
    ).toBeNull();

    fireEvent.change(screen.getByLabelText("notifications.page.readState"), {
      target: { value: "unread" },
    });
    expect(screen.getByText("notifications.page.noMatches")).toBeTruthy();
  });

  it("marks every notification for the account as read", () => {
    seed([notification({ id: "a" }), notification({ id: "b" })]);
    render(<NotificationsPage />);

    fireEvent.click(
      screen.getByRole("button", { name: "notifications.page.markAllRead" })
    );

    expect(
      useNotificationsStore.getState().accounts[ACCOUNT].readIds.sort()
    ).toEqual(["a", "b"]);
    expect(
      (
        screen.getByRole("button", {
          name: "notifications.page.markAllRead",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
  });
});
