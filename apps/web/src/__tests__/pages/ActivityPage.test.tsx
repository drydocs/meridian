import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import {
  ActivityPage,
  buildEarningsCsv,
  buildTransactionsCsv,
} from "../../pages/ActivityPage";
import { useActivityStore, type LocalActivity } from "../../store/activity";
import { useWalletStore } from "../../store/wallet";
import * as downloadModule from "../../lib/download";
import * as positionHistoryHook from "../../hooks/usePositionHistory";
import en from "../../../messages/en.json";
import fr from "../../../messages/fr.json";

const KEY = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const OTHER_KEY = "GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6";

function makeActivity(overrides: Partial<LocalActivity> = {}): LocalActivity {
  return {
    id: "a1",
    action: "deposit",
    amount: "100",
    asset: "USDC",
    vaultId: "meridian-usdc",
    vaultName: "Meridian USDC",
    publicKey: KEY,
    timestamp: "2026-11-15T10:00:00.000Z",
    status: "confirmed",
    transactionHash: "a".repeat(64),
    ...overrides,
  };
}

function renderPage() {
  const queryClient = new QueryClient();
  const i18n = createInstance();
  void i18n.init({
    resources: { en: { translation: en }, fr: { translation: fr } },
    lng: "en",
    fallbackLng: "en",
    initAsync: false,
    interpolation: { escapeValue: false },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <ActivityPage />
      </I18nextProvider>
    </QueryClientProvider>
  );
}

describe("ActivityPage", () => {
  beforeEach(() => {
    localStorage.clear();
    useWalletStore.setState({ publicKey: KEY, connected: true });
    useActivityStore.setState({ activities: [], latestReceipt: null });
    vi.spyOn(positionHistoryHook, "usePositionHistory").mockReturnValue({
      data: [
        {
          timestamp: Date.parse("2026-11-15T00:00:00.000Z"),
          totalValue: 105,
          totalEarned: 5,
          vaults: [
            {
              vaultId: "meridian-usdc",
              protocol: "meridian",
              value: 105,
              earned: 5,
            },
          ],
        },
      ],
    } as unknown as ReturnType<typeof positionHistoryHook.usePositionHistory>);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("never shows another account's rows", () => {
    useActivityStore.setState({
      activities: [
        makeActivity({ id: "mine", publicKey: KEY, amount: "100" }),
        makeActivity({ id: "theirs", publicKey: OTHER_KEY, amount: "999" }),
      ],
    });
    renderPage();

    const items = screen.getAllByTestId("local-activity-item");
    expect(items).toHaveLength(1);
    expect(screen.queryByText(/999/)).toBeNull();
  });

  it("combines action, status, vault, and date range filters", () => {
    useActivityStore.setState({
      activities: [
        makeActivity({
          id: "1",
          action: "deposit",
          status: "confirmed",
          vaultId: "v1",
          vaultName: "Vault 1",
          timestamp: "2026-11-10T10:00:00.000Z",
        }),
        makeActivity({
          id: "2",
          action: "withdraw",
          status: "confirmed",
          vaultId: "v1",
          vaultName: "Vault 1",
          timestamp: "2026-11-15T10:00:00.000Z",
        }),
        makeActivity({
          id: "3",
          action: "withdraw",
          status: "failed",
          vaultId: "v2",
          vaultName: "Vault 2",
          timestamp: "2026-11-20T10:00:00.000Z",
        }),
      ],
    });
    renderPage();
    expect(screen.getAllByTestId("local-activity-item")).toHaveLength(3);

    fireEvent.change(screen.getByLabelText("Action"), {
      target: { value: "withdraw" },
    });
    expect(screen.getAllByTestId("local-activity-item")).toHaveLength(2);

    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "confirmed" },
    });
    expect(screen.getAllByTestId("local-activity-item")).toHaveLength(1);

    fireEvent.change(screen.getByLabelText("From date"), {
      target: { value: "2026-11-16" },
    });
    expect(screen.queryAllByTestId("local-activity-item")).toHaveLength(0);
  });

  it("applies date bounds as local calendar days", () => {
    useActivityStore.setState({
      activities: [
        makeActivity({
          id: "late",
          timestamp: new Date(2026, 10, 15, 23, 30).toISOString(),
        }),
        makeActivity({
          id: "early",
          timestamp: new Date(2026, 10, 15, 0, 30).toISOString(),
        }),
        makeActivity({
          id: "next",
          timestamp: new Date(2026, 10, 16, 0, 30).toISOString(),
        }),
        makeActivity({
          id: "prev",
          timestamp: new Date(2026, 10, 14, 23, 30).toISOString(),
        }),
      ],
    });
    renderPage();

    fireEvent.change(screen.getByLabelText("From date"), {
      target: { value: "2026-11-15" },
    });
    fireEvent.change(screen.getByLabelText("To date"), {
      target: { value: "2026-11-15" },
    });
    expect(screen.getAllByTestId("local-activity-item")).toHaveLength(2);
  });

  it("asks for confirmation before clearing history", () => {
    useActivityStore.setState({
      activities: [makeActivity({ id: "keep", publicKey: KEY })],
    });
    renderPage();

    fireEvent.click(screen.getByRole("button", { name: "Clear history" }));
    expect(useActivityStore.getState().activities).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Keep history" }));
    expect(useActivityStore.getState().activities).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Clear history" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete" }));
    expect(useActivityStore.getState().activities).toHaveLength(0);
  });

  it("paginates 25 items at a time with Load more", () => {
    useActivityStore.setState({
      activities: Array.from({ length: 30 }, (_, idx) =>
        makeActivity({
          id: `row-${idx}`,
          amount: String(idx + 1),
          timestamp: new Date(
            Date.parse("2026-11-30T10:00:00.000Z") - idx * 3600_000
          ).toISOString(),
        })
      ),
    });
    renderPage();

    expect(screen.getAllByTestId("local-activity-item")).toHaveLength(25);
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(screen.getAllByTestId("local-activity-item")).toHaveLength(30);
  });

  it("downloads transactions CSV and earnings CSV with exact headers", () => {
    const downloadSpy = vi
      .spyOn(downloadModule, "downloadTextFile")
      .mockImplementation(() => {});

    useActivityStore.setState({
      activities: [makeActivity({ id: "tx1", vaultName: "=EVIL()" })],
    });
    renderPage();

    fireEvent.click(
      screen.getByRole("button", { name: "Download transactions CSV" })
    );
    expect(downloadSpy).toHaveBeenCalledTimes(1);
    const [txName, txContent] = downloadSpy.mock.calls[0]!;
    expect(txName).toMatch(
      /^meridian-activity-GBBD-FLA5-\d{4}-\d{2}-\d{2}\.csv$/
    );
    const txLines = txContent.split("\n");
    expect(txLines[0]).toBe(
      "timestamp_iso,action,amount,asset,vault_id,vault_name,status,transaction_hash,explorer_url"
    );
    expect(txLines[1]).toContain("'=EVIL()");

    fireEvent.click(
      screen.getByRole("button", { name: "Download earnings CSV" })
    );
    expect(downloadSpy).toHaveBeenCalledTimes(2);
    const [earnName, earnContent] = downloadSpy.mock.calls[1]!;
    expect(earnName).toMatch(
      /^meridian-earnings-GBBD-FLA5-\d{4}-\d{2}-\d{2}\.csv$/
    );
    const earnLines = earnContent.split("\n");
    expect(earnLines[0]).toBe(
      "timestamp_iso,total_value,total_earned,vault_meridian-usdc"
    );
  });

  it("builds CSV payloads directly via helper functions", () => {
    expect(buildTransactionsCsv([]).split("\n")[0]).toBe(
      "timestamp_iso,action,amount,asset,vault_id,vault_name,status,transaction_hash,explorer_url"
    );
    expect(buildEarningsCsv([]).split("\n")[0]).toBe(
      "timestamp_iso,total_value,total_earned"
    );
  });
});
