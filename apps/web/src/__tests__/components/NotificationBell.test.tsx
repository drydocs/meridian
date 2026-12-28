import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import i18next from "i18next";
import { I18nextProvider } from "react-i18next";
import type { Notification } from "@meridian/stellar-sdk-helpers";
import en from "../../../messages/en.json";
import fr from "../../../messages/fr.json";
import { NotificationBell } from "../../components/ui/NotificationBell";
import { useNotificationsStore } from "../../store/notifications";
import { useWalletStore } from "../../store/wallet";

vi.mock("../../hooks/useVaults", () => ({
  useVaults: () => ({
    data: {
      vaults: [{ id: "meridian-usdc", name: "Meridian", label: "USDC Vault" }],
      recommendedVaultId: "meridian-usdc",
    },
    isLoading: false,
    isError: false,
  }),
}));

function createI18n(lng: "en" | "fr" = "en") {
  const instance = i18next.createInstance();
  void instance.init({
    lng,
    fallbackLng: "en",
    resources: {
      en: { translation: en },
      fr: { translation: fr },
    },
    interpolation: { escapeValue: false },
  });
  return instance;
}

function makeNotification(
  index: number,
  overrides: Partial<Notification> = {}
): Notification {
  return {
    id: `notif-${index}`,
    kind: "deposit_confirmed",
    severity: "info",
    audience: "account",
    vaultId: "meridian-usdc",
    ledger: 1000 + index,
    timestamp: new Date(Date.now() - index * 60_000).toISOString(),
    txHash: `${String(index).padStart(2, "0")}${"a".repeat(62)}`,
    data: {
      caller: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
      amount: "1000000000",
    },
    ...overrides,
  };
}

function renderBell(lng: "en" | "fr" = "en") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const i18nInstance = createI18n(lng);
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18nInstance}>
        <div data-testid="header-pill">
          <NotificationBell />
        </div>
      </I18nextProvider>
    </QueryClientProvider>
  );
}

describe("NotificationBell", () => {
  beforeEach(() => {
    useNotificationsStore.setState({ accounts: {} });
    useWalletStore.setState({ connected: false, publicKey: null });
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("shows the unread count in the badge and aria-label and caps the badge at 9+", () => {
    useNotificationsStore
      .getState()
      .ingest(null, [
        makeNotification(1),
        makeNotification(2),
        makeNotification(3),
      ]);

    renderBell();

    const bell = screen.getByTestId("notification-bell");
    expect(bell.getAttribute("aria-label")).toBe("Notifications, 3 unread");
    expect(screen.getByTestId("notification-badge").textContent).toBe("3");

    act(() => {
      const twelve = Array.from({ length: 12 }, (_, i) =>
        makeNotification(i + 1)
      );
      useNotificationsStore.getState().ingest(null, twelve);
    });

    expect(bell.getAttribute("aria-label")).toBe("Notifications, 12 unread");
    expect(screen.getByTestId("notification-badge").textContent).toBe("9+");
  });

  it("switches to the red critical state when an unread critical item exists and clears when read", () => {
    useNotificationsStore.getState().ingest(null, [
      makeNotification(1, {
        kind: "vault_paused",
        severity: "critical",
        audience: "all",
        data: { paused: true },
      }),
    ]);

    renderBell();

    const bell = screen.getByTestId("notification-bell");
    expect(bell.getAttribute("data-critical")).toBe("true");
    expect(bell.className).toContain("red");

    fireEvent.click(bell);
    fireEvent.click(screen.getByTestId("notification-mark-all-read"));

    expect(bell.getAttribute("data-critical")).toBe("false");
    expect(screen.queryByTestId("notification-badge")).toBeNull();
    expect(bell.getAttribute("aria-label")).toBe("Notifications, no unread");
  });

  it("portals the popover to document.body, caps at 10 newest items, and renders explorer and View all links", () => {
    const twelve = Array.from({ length: 12 }, (_, i) =>
      makeNotification(i + 1)
    );
    useNotificationsStore.getState().ingest(null, twelve);

    renderBell();

    const headerPill = screen.getByTestId("header-pill");
    const bell = screen.getByTestId("notification-bell");
    fireEvent.click(bell);

    const popover = screen.getByTestId("notification-popover");
    expect(popover.parentElement).toBe(document.body);
    expect(headerPill.contains(popover)).toBe(false);

    const items = within(popover).getAllByTestId("notification-item");
    expect(items).toHaveLength(10);

    const firstTxLink = within(items[0]).getByRole("link", {
      name: /view tx/i,
    });
    expect(firstTxLink.getAttribute("href")).toContain("stellar.expert");

    const viewAll = screen.getByTestId("notification-view-all");
    expect(viewAll.getAttribute("href")).toBe("/app/notifications");
  });

  it("supports keyboard navigation, Escape to close with focus return, and outside click to close", () => {
    useNotificationsStore
      .getState()
      .ingest(null, [makeNotification(1), makeNotification(2)]);

    renderBell();

    const bell = screen.getByTestId("notification-bell");
    bell.focus();
    fireEvent.click(bell);

    const popover = screen.getByTestId("notification-popover");
    expect(popover.contains(document.activeElement)).toBe(true);

    // Move through items with ArrowDown
    const firstFocused = document.activeElement;
    fireEvent.keyDown(popover, { key: "ArrowDown" });
    expect(document.activeElement).not.toBe(firstFocused);
    expect(popover.contains(document.activeElement)).toBe(true);

    // Escape closes popover and restores focus to the bell button
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("notification-popover")).toBeNull();
    expect(document.activeElement).toBe(bell);

    // Re-open and verify outside click closes it
    fireEvent.click(bell);
    expect(screen.getByTestId("notification-popover")).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId("notification-popover")).toBeNull();
  });

  it("announces a newly arrived critical notification in a polite live region", () => {
    renderBell();

    const liveRegion = screen.getByTestId("notification-live-region");
    expect(liveRegion.getAttribute("aria-live")).toBe("polite");
    expect(liveRegion.textContent).toBe("");

    act(() => {
      useNotificationsStore.getState().ingest(null, [
        makeNotification(99, {
          kind: "vault_paused",
          severity: "critical",
          audience: "all",
          data: { paused: true },
        }),
      ]);
    });

    expect(liveRegion.textContent).toContain("Vault paused");
    expect(liveRegion.textContent).not.toContain("\u2014");
    expect(liveRegion.textContent).not.toContain(":");
  });

  it("reads account-scoped notifications when a wallet is connected", () => {
    const account = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
    useWalletStore.setState({ connected: true, publicKey: account });
    useNotificationsStore
      .getState()
      .ingest(account, [makeNotification(1), makeNotification(2)]);

    renderBell();

    expect(screen.getByTestId("notification-badge").textContent).toBe("2");
  });
});
