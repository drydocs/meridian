import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { TransactionSimulationDialog } from "../../components/dashboard/TransactionSimulationDialog";
import {
  useTransactionReviewStore,
  type BuiltTransaction,
  type TransactionReviewOutcome,
} from "../../store/transactionReview";

const mockLanguage = vi.hoisted(() => ({ value: "en" }));
const quote = vi.hoisted(() => ({
  action: "deposit" as const,
  expectedShares: "9.5",
  grossAssets: "10",
  performanceFee: "0",
  treasuryShares: "0",
  availableLiquidity: null,
  depositCapHeadroom: "100",
  maxWithdrawable: null,
  isLiquidityExceeded: false,
  networkFee: null,
  recommendedMinimum: "9.4",
  slippageBps: 50,
  ledger: 123,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: mockLanguage.value },
  }),
}));

vi.mock("../../hooks/useTransactionQuote", () => ({
  useTransactionQuote: () => ({ data: quote }),
}));

const BUILT: BuiltTransaction = {
  xdr: "XDR",
  fee: "125000",
  simulationResult: "95000000",
};

const store = () => useTransactionReviewStore.getState();

function open(
  operation: "deposit" | "withdraw" | "withdraw_assets",
  prepare: (slippageBps: number) => Promise<BuiltTransaction>
) {
  let outcome!: Promise<TransactionReviewOutcome>;
  act(() => {
    outcome = store().review(
      {
        operation,
        amount: "10",
        asset: "USDC",
        minimumReceived: "9.4",
        slippageBps: 50,
        quoteRequest: {
          action: operation,
          walletAddress: "GTEST",
          vaultId: "vault",
          ...(operation === "deposit"
            ? { amount: "10" }
            : operation === "withdraw_assets"
              ? { assets: "10" }
              : { shares: "10" }),
          slippageBps: 50,
        },
      },
      async (slippageBps) => ({
        status: "ready",
        quote,
        built: await prepare(slippageBps),
      }),
      (err) => (err instanceof Error ? err.message : "failed")
    );
  });
  return outcome;
}

afterEach(() => {
  act(() => store().cancel());
  mockLanguage.value = "en";
});

describe("TransactionSimulationDialog", () => {
  it("renders nothing while no review is open", () => {
    render(<TransactionSimulationDialog />);
    expect(screen.queryByTestId("transaction-simulation-dialog")).toBeNull();
  });

  it("shows a loading state while the transaction is simulated", () => {
    render(<TransactionSimulationDialog />);
    open("deposit", () => new Promise(() => {}));

    expect(screen.getByRole("status").textContent).toBe(
      "vaultPanel.simulation.loading"
    );
    expect(screen.queryByTestId("simulation-confirm")).toBeNull();
  });

  it("summarizes a simulated deposit before signing", async () => {
    render(<TransactionSimulationDialog />);
    open("deposit", async () => BUILT);

    const dialog = await screen.findByTestId("transaction-simulation-dialog");
    expect(dialog.textContent).toContain("vaultPanel.simulation.deposit");
    expect(dialog.textContent).toContain("10 USDC");
    expect(dialog.textContent).toContain(
      "vaultPanel.simulation.expectedShares"
    );
    expect(dialog.textContent).toContain("9.5 mUSDC");
    expect(dialog.textContent).toContain("vaultPanel.simulation.gross");
    expect(dialog.textContent).toContain(
      "vaultPanel.simulation.performanceFee"
    );
    expect(dialog.textContent).toContain("vaultPanel.simulation.slippage");
    expect(dialog.textContent).toContain("0.0125 XLM");
    expect(dialog.textContent).toContain("9.4 mUSDC");
    expect(dialog.textContent).not.toContain("XDR");
  });

  it("summarizes a simulated withdrawal in the vault asset", async () => {
    render(<TransactionSimulationDialog />);
    open("withdraw", async () => ({ ...BUILT, simulationResult: "49500000" }));

    const dialog = await screen.findByTestId("transaction-simulation-dialog");
    expect(dialog.textContent).toContain("vaultPanel.simulation.withdraw");
    expect(dialog.textContent).toContain("10 mUSDC");
    expect(dialog.textContent).toContain(
      "vaultPanel.simulation.net"
    );
    expect(dialog.textContent).toContain("4.95 USDC");
  });

  it("shows the shares to burn for an exact USDC withdrawal", async () => {
    render(<TransactionSimulationDialog />);
    open("withdraw_assets", async () => ({
      ...BUILT,
      simulationResult: "100000000",
      sharesToBurn: "9.6",
      maxSharesIn: "9.648",
    }));

    const dialog = await screen.findByTestId("transaction-simulation-dialog");
    expect(dialog.textContent).toContain("vaultPanel.simulation.withdraw");
    expect(dialog.textContent).toContain("10 USDC");
    expect(dialog.textContent).toContain(
      "vaultPanel.simulation.net"
    );
    expect(dialog.textContent).toContain("10 USDC");
    expect(dialog.textContent).toContain("vaultPanel.simulation.sharesToBurn");
    expect(dialog.textContent).toContain("9.6 mUSDC");
    expect(dialog.textContent).toContain("vaultPanel.simulation.maximumShares");
    expect(dialog.textContent).toContain("9.648 mUSDC");
    expect(dialog.textContent).toContain(
      "vaultPanel.simulation.minimumReceived"
    );
  });

  it("formats the numbers for the active locale", async () => {
    mockLanguage.value = "fr";
    render(<TransactionSimulationDialog />);
    open("deposit", async () => BUILT);

    const dialog = await screen.findByTestId("transaction-simulation-dialog");
    expect(dialog.textContent).toContain("9,5");
  });

  it("re-quotes when the user selects a slippage preset", async () => {
    render(<TransactionSimulationDialog />);
    const prepare = vi.fn(async () => BUILT);
    const outcome = open("deposit", prepare);
    await screen.findByTestId("simulation-confirm");

    expect(
      screen.getByTestId("simulation-slippage-50").getAttribute("aria-pressed")
    ).toBe("true");
    fireEvent.click(screen.getByTestId("simulation-slippage-100"));

    await vi.waitFor(() =>
      expect(store().request?.slippageBps).toBe(100)
    );
    expect(prepare).toHaveBeenLastCalledWith(100);
    act(() => store().cancel());
    await expect(outcome).resolves.toMatchObject({ xdr: null });
  });

  it("falls back to the raw value when a stroop amount is not numeric", async () => {
    render(<TransactionSimulationDialog />);
    open("deposit", async () => ({ ...BUILT, fee: "n/a" }));

    const dialog = await screen.findByTestId("transaction-simulation-dialog");
    expect(dialog.textContent).toContain("n/a XLM");
  });

  it("resolves the review when the user continues to the wallet", async () => {
    render(<TransactionSimulationDialog />);
    const outcome = open("deposit", async () => BUILT);

    fireEvent.click(await screen.findByTestId("simulation-confirm"));

    await expect(outcome).resolves.toEqual({ xdr: "XDR" });
    expect(screen.queryByTestId("transaction-simulation-dialog")).toBeNull();
  });

  it("lets the user cancel without opening the wallet", async () => {
    render(<TransactionSimulationDialog />);
    const outcome = open("deposit", async () => BUILT);
    await screen.findByTestId("simulation-confirm");

    fireEvent.click(screen.getByTestId("simulation-cancel"));

    await expect(outcome).resolves.toEqual({ xdr: null, error: null });
  });

  it("cancels on Escape", async () => {
    render(<TransactionSimulationDialog />);
    const outcome = open("deposit", async () => BUILT);
    await screen.findByTestId("simulation-confirm");

    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Enter" });

    await expect(outcome).resolves.toMatchObject({ xdr: null });
  });

  it("shows a retryable error when the simulation fails and a new quote after retrying", async () => {
    render(<TransactionSimulationDialog />);
    const prepare = vi
      .fn<() => Promise<BuiltTransaction>>()
      .mockRejectedValueOnce(new Error("Pool is frozen"))
      .mockResolvedValueOnce({ ...BUILT, simulationResult: "94000000" });
    const outcome = open("deposit", prepare);

    expect((await screen.findByRole("alert")).textContent).toBe(
      "vaultPanel.simulation.failed"
    );
    expect(screen.getByText("Pool is frozen")).toBeTruthy();
    expect(screen.queryByTestId("simulation-confirm")).toBeNull();

    fireEvent.click(screen.getByTestId("simulation-retry"));

    const dialog = await screen.findByTestId("simulation-confirm");
    expect(dialog).toBeTruthy();
    expect(
      screen.getByTestId("transaction-simulation-dialog").textContent
    ).toContain("9.4 mUSDC");
    fireEvent.click(dialog);
    await expect(outcome).resolves.toEqual({ xdr: "XDR" });
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it("omits the detail line when the failure has no message", async () => {
    render(<TransactionSimulationDialog />);
    act(() => {
      void store().review(
        {
          operation: "deposit",
          amount: "1",
          asset: "USDC",
          minimumReceived: "1",
        },
        async () => {
          throw new Error("x");
        },
        () => ""
      );
    });

    await screen.findByRole("alert");
    expect(screen.getByTestId("simulation-retry")).toBeTruthy();
  });

  describe("mobile wallet signing notice", () => {
    const originalMatchMedia = window.matchMedia;

    function mockPointerCoarse(matches: boolean) {
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: query === "(pointer: coarse)" ? matches : false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));
    }

    afterEach(() => {
      window.matchMedia = originalMatchMedia;
      window.localStorage.removeItem("meridian-wc-session-topic");
    });

    it("shows the notice only when awaitingMobileWallet is true", async () => {
      const { rerender } = render(
        <TransactionSimulationDialog awaitingMobileWallet={false} />
      );
      open("deposit", async () => BUILT);
      await screen.findByTestId("simulation-confirm");

      expect(screen.queryByTestId("mobile-wallet-notice")).toBeNull();

      rerender(<TransactionSimulationDialog awaitingMobileWallet />);
      expect(screen.getByTestId("mobile-wallet-notice")).toBeTruthy();
    });

    it("shows Open wallet app only under (pointer: coarse) when a session topic exists", async () => {
      mockPointerCoarse(true);
      window.localStorage.setItem("meridian-wc-session-topic", "topic-abc");

      const { unmount } = render(
        <TransactionSimulationDialog awaitingMobileWallet />
      );
      open("deposit", async () => BUILT);
      await screen.findByTestId("simulation-confirm");

      expect(screen.getByText("walletConnect.openWalletApp")).toBeTruthy();
      unmount();

      window.localStorage.removeItem("meridian-wc-session-topic");
      const { unmount: unmountNoTopic } = render(
        <TransactionSimulationDialog awaitingMobileWallet />
      );
      expect(screen.queryByText("walletConnect.openWalletApp")).toBeNull();
      unmountNoTopic();

      mockPointerCoarse(false);
      window.localStorage.setItem("meridian-wc-session-topic", "topic-abc");
      render(<TransactionSimulationDialog awaitingMobileWallet />);
      expect(screen.queryByText("walletConnect.openWalletApp")).toBeNull();
    });
  });
});
