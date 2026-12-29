import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { VaultPanel } from "../../components/dashboard/VaultPanel";
import { useWalletStore } from "../../store/wallet";
import { useVaults } from "../../hooks/useVaults";
import { usePositions } from "../../hooks/usePositions";
import { useVaultActions } from "../../hooks/useVaultActions";
import { useWalletConnect } from "../../hooks/useWalletConnect";
import { useDepositReadiness } from "../../hooks/useDepositReadiness";
import { APP_NETWORK } from "@meridian/shared";

const refetchPositions = vi.fn();
const deposit = vi.fn(async () => true);
const withdraw = vi.fn(async () => true);
const handleConnect = vi.fn();
const cancelConnect = vi.fn();
const retryConnect = vi.fn();
const acceptRiskDisclosure = vi.fn();
const cancelRiskDisclosure = vi.fn();

const VAULT = {
  id: "meridian-usdc",
  protocol: "meridian",
  asset: "USDC",
  name: "Meridian",
  label: "USDC Vault",
  apy: 8,
  tvl: 10_000,
  userBalance: 0,
  riskLevel: "safe" as const,
};

const POSITION = {
  vaultId: "meridian-usdc",
  shares: 50,
  deposited: 100,
  earned: 5,
  entryTime: 1_700_000_000,
};

vi.mock("../../components/dashboard/YieldHistoryChart", () => ({
  YieldHistoryChart: () => null,
}));
vi.mock("../../hooks/useVaults", () => ({ useVaults: vi.fn() }));
vi.mock("../../hooks/usePositions", () => ({ usePositions: vi.fn() }));
vi.mock("../../hooks/useVaultActions", () => ({ useVaultActions: vi.fn() }));
vi.mock("../../hooks/useWalletConnect", () => ({ useWalletConnect: vi.fn() }));
vi.mock("../../hooks/useDepositReadiness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useDepositReadiness")>()),
  useDepositReadiness: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

function mockBalance(balance: number, refetch = vi.fn()) {
  vi.mocked(useDepositReadiness).mockReturnValue({
    status: "ready",
    data: {
      usdc: {
        hasTrustline: true,
        heldBalance: balance,
        sellingLiabilities: 0,
        availableBalance: balance,
      },
      musdc: { hasTrustline: true },
      xlm: {
        balance: 10,
        reserve: 1,
        availableForFees: 9,
        isReady: true,
        needed: 0,
      },
    },
    refetch,
  });
}

function mockVaultsLoaded() {
  vi.mocked(useVaults).mockReturnValue({
    data: { vaults: [VAULT], recommendedVaultId: "meridian-usdc" },
    isLoading: false,
  } as ReturnType<typeof useVaults>);
}

function mockPositions(overrides: Partial<ReturnType<typeof usePositions>>) {
  vi.mocked(usePositions).mockReturnValue({
    data: [],
    isError: false,
    refetch: refetchPositions,
    ...overrides,
  } as ReturnType<typeof usePositions>);
}

function mockConnect(overrides: Partial<ReturnType<typeof useWalletConnect>>) {
  vi.mocked(useWalletConnect).mockReturnValue({
    handleConnect,
    cancelConnect,
    retryConnect,
    status: "idle",
    attemptedWalletId: "freighter",
    showRiskDisclosure: false,
    acceptRiskDisclosure,
    cancelRiskDisclosure,
    ...overrides,
  } as ReturnType<typeof useWalletConnect>);
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  useWalletStore.setState({
    publicKey: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    connected: true,
    walletNetwork: APP_NETWORK.network,
  });
  mockVaultsLoaded();
  mockPositions({ isError: false });
  vi.mocked(useVaultActions).mockReturnValue({
    deposit,
    withdraw,
    isDepositing: false,
    isWithdrawing: false,
    isSigning: false,
    cancelPending: vi.fn(),
  } as unknown as ReturnType<typeof useVaultActions>);
  mockConnect({});
  // Default: no balance information — DepositTab's guard is skipped.
  vi.mocked(useDepositReadiness).mockReturnValue({
    status: "loading",
    data: undefined,
    refetch: vi.fn(),
  });
});

describe("VaultPanel — position load error", () => {
  it("shows an error message with a retry button when positions fail to load", () => {
    mockPositions({ isError: true });
    render(<VaultPanel />);

    expect(screen.getByText("vaultPanel.positionsError")).toBeDefined();
    const retryButton = screen.getByText("common.retry");
    fireEvent.click(retryButton);
    expect(refetchPositions).toHaveBeenCalledTimes(1);
  });

  it("keeps the deposit tab usable while positions fail to load", () => {
    mockPositions({ isError: true });
    render(<VaultPanel />);

    const amountInput = screen.getByPlaceholderText("0.00");
    fireEvent.change(amountInput, { target: { value: "10" } });

    const depositButton = screen.getByTestId(
      "vault-deposit-submit"
    ) as HTMLButtonElement;
    expect(depositButton.disabled).toBe(false);
  });

  it("does not show the error message once positions load successfully", () => {
    mockPositions({ isError: false, data: [POSITION] });
    render(<VaultPanel />);

    expect(screen.queryByText("vaultPanel.positionsError")).toBeNull();
  });
});

describe("VaultPanel — disconnected", () => {
  it("prompts to connect instead of showing deposit/withdraw tabs", () => {
    useWalletStore.setState({ publicKey: null, connected: false });
    render(<VaultPanel />);

    expect(screen.getByText("vaultPanel.connectUSDC")).toBeDefined();
    expect(screen.queryByText("vaultPanel.deposit")).toBeNull();
  });

  it("calls handleConnect when the connect button is clicked", () => {
    useWalletStore.setState({ publicKey: null, connected: false });
    render(<VaultPanel />);

    fireEvent.click(screen.getByText("common.connectWallet"));
    expect(handleConnect).toHaveBeenCalledTimes(1);
  });

  it("renders the risk disclosure modal when the connect hook says to show it", () => {
    useWalletStore.setState({ publicKey: null, connected: false });
    mockConnect({ showRiskDisclosure: true });
    render(<VaultPanel />);

    fireEvent.click(screen.getByTestId("risk-disclosure-accept"));
    expect(acceptRiskDisclosure).not.toHaveBeenCalled(); // disabled until checked

    fireEvent.click(screen.getByTestId("risk-disclosure-acknowledgement"));
    fireEvent.click(screen.getByTestId("risk-disclosure-accept"));
    expect(acceptRiskDisclosure).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("risk-disclosure-cancel"));
    expect(cancelRiskDisclosure).toHaveBeenCalledTimes(1);
  });

  it("does not render the risk disclosure modal when the connect hook says not to", () => {
    useWalletStore.setState({ publicKey: null, connected: false });
    mockConnect({ showRiskDisclosure: false });
    render(<VaultPanel />);

    expect(screen.queryByTestId("risk-disclosure")).toBeNull();
  });
});

describe("VaultPanel — tab switcher", () => {
  it("translates the tab labels instead of rendering raw tab ids", () => {
    render(<VaultPanel />);

    expect(screen.getByTestId("vault-tab-deposit").textContent).toBe(
      "vaultPanel.deposit"
    );
    expect(screen.getByTestId("vault-tab-withdraw").textContent).toBe(
      "vaultPanel.withdraw"
    );
  });

  it("exposes proper WAI-ARIA tab semantics and supports arrow key navigation", () => {
    render(<VaultPanel />);

    const tablist = screen.getByRole("tablist");
    expect(tablist).toBeDefined();

    const depositTab = screen.getByRole("tab", { name: "vaultPanel.deposit" });
    const withdrawTab = screen.getByRole("tab", {
      name: "vaultPanel.withdraw",
    });

    expect(depositTab.getAttribute("aria-selected")).toBe("true");
    expect(depositTab.getAttribute("tabindex")).toBe("0");
    expect(withdrawTab.getAttribute("aria-selected")).toBe("false");
    expect(withdrawTab.getAttribute("tabindex")).toBe("-1");

    const tabpanel = screen.getByRole("tabpanel");
    expect(tabpanel.getAttribute("id")).toBe("vault-tabpanel-deposit");
    expect(tabpanel.getAttribute("aria-labelledby")).toBe("vault-tab-deposit");

    // Arrow navigation from deposit to withdraw
    fireEvent.keyDown(depositTab, { key: "ArrowRight" });

    expect(withdrawTab.getAttribute("aria-selected")).toBe("true");
    expect(withdrawTab.getAttribute("tabindex")).toBe("0");
    expect(depositTab.getAttribute("aria-selected")).toBe("false");
    expect(screen.getByRole("tabpanel").getAttribute("id")).toBe(
      "vault-tabpanel-withdraw"
    );
  });
});

describe("VaultPanel — deposit", () => {
  beforeEach(() => {
    // Deposit tests exercise the state after the disclosure is already
    // accepted; the case where it isn't (e.g. a wallet connected elsewhere,
    // skipping the gate) is covered separately below.
    window.localStorage.setItem("meridian-risk-disclosure-accepted", "true");
  });

  it("omits a panel-side slippage floor for a first-time depositor", async () => {
    // Panel always defers flooring to useVaultActions (fresh vault state).
    // Passing undefined here is intentional — not a 1:1 guess.
    render(<VaultPanel />);

    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "25" },
    });
    fireEvent.click(screen.getByTestId("vault-deposit-submit"));

    await waitFor(() => {
      expect(deposit).toHaveBeenCalledWith(
        "25",
        "meridian-usdc",
        "USDC",
        undefined,
        true
      );
    });
    await waitFor(() => {
      expect(screen.getByPlaceholderText("0.00")).toHaveProperty("value", "");
    });
  });

  it("defers slippage floor computation to useVaultActions (fresh vault state)", async () => {
    mockPositions({ isError: false, data: [POSITION] });
    render(<VaultPanel />);

    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "25" },
    });
    fireEvent.click(screen.getByTestId("vault-deposit-submit"));

    await waitFor(() => {
      // Panel must not price from stale position.deposited/shares; the
      // action hook fetches live totalAssets/totalShares at build time.
      expect(deposit).toHaveBeenCalledWith(
        "25",
        "meridian-usdc",
        "USDC",
        undefined,
        true
      );
    });
  });

  it("deposits with no slippage floor when the caller only holds a position in a different vault", async () => {
    // A position in some other (legacy) vault carries an unrelated price
    // and must not be used to compute a floor for a deposit into bestVault.
    mockPositions({
      isError: false,
      data: [{ ...POSITION, vaultId: "blend-usdc-fixed" }],
    });
    render(<VaultPanel />);

    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "25" },
    });
    fireEvent.click(screen.getByTestId("vault-deposit-submit"));

    await waitFor(() => {
      expect(deposit).toHaveBeenCalledWith(
        "25",
        "meridian-usdc",
        "USDC",
        undefined,
        true
      );
    });
  });

  it("shows the risk disclosure instead of silently no-opping when the accepted flag is absent, then deposits once accepted", async () => {
    window.localStorage.clear();
    render(<VaultPanel />);

    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "25" },
    });
    fireEvent.click(screen.getByTestId("vault-deposit-submit"));

    expect(deposit).not.toHaveBeenCalled();
    expect(screen.getByTestId("risk-disclosure")).toBeDefined();

    fireEvent.click(screen.getByTestId("risk-disclosure-acknowledgement"));
    fireEvent.click(screen.getByTestId("risk-disclosure-accept"));

    await waitFor(() => {
      expect(deposit).toHaveBeenCalledWith(
        "25",
        "meridian-usdc",
        "USDC",
        undefined,
        true
      );
    });
  });
});

const OTHER_VAULT = {
  ...VAULT,
  id: "blend-usdc-fixed",
  protocol: "blend",
  label: "Blend Fixed",
  apy: 5,
};
const OTHER_POSITION = {
  ...POSITION,
  vaultId: "blend-usdc-fixed",
  shares: 20,
  deposited: 40,
  earned: 2,
};

function mockVaultList(recommendedVaultId: string | null = "meridian-usdc") {
  vi.mocked(useVaults).mockReturnValue({
    data: { vaults: [VAULT, OTHER_VAULT], recommendedVaultId },
    isLoading: false,
  } as ReturnType<typeof useVaults>);
}

describe("VaultPanel — withdraw", () => {
  it.each([null, "unavailable-vault"])(
    "still lists the position when the recommendation is %s",
    (recommendedVaultId) => {
      vi.mocked(useVaults).mockReturnValue({
        data: { vaults: [VAULT], recommendedVaultId },
        isLoading: false,
      } as ReturnType<typeof useVaults>);
      mockPositions({ data: [POSITION] });
      render(<VaultPanel />);

      expect(screen.getByTestId("position-meridian-usdc")).toBeDefined();
      fireEvent.click(screen.getByTestId("vault-tab-withdraw"));
      expect(
        screen.getByTestId("vault-withdraw-submit-meridian-usdc")
      ).toBeDefined();
    }
  );

  it("shows the position and withdraws the entered USDC amount by default", async () => {
    mockPositions({ isError: false, data: [POSITION] });
    render(<VaultPanel />);

    fireEvent.click(screen.getByTestId("vault-tab-withdraw"));
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "10" },
    });
    fireEvent.click(screen.getByTestId("vault-withdraw-submit-meridian-usdc"));

    await waitFor(() => {
      expect(withdraw).toHaveBeenCalledWith(
        "10",
        "meridian-usdc",
        "USDC",
        undefined,
        "usdc"
      );
    });
  });

  it("burns the entered shares once the share mode is chosen", async () => {
    mockPositions({ isError: false, data: [POSITION] });
    render(<VaultPanel />);

    fireEvent.click(screen.getByTestId("vault-tab-withdraw"));
    fireEvent.click(
      screen.getByTestId("vault-withdraw-mode-shares-meridian-usdc")
    );
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "10" },
    });
    fireEvent.click(screen.getByTestId("vault-withdraw-submit-meridian-usdc"));

    await waitFor(() => {
      expect(withdraw).toHaveBeenCalledWith(
        "10",
        "meridian-usdc",
        "USDC",
        undefined
      );
    });
  });

  it("clears the typed amount when the withdraw mode changes", () => {
    mockPositions({ isError: false, data: [POSITION] });
    render(<VaultPanel />);

    fireEvent.click(screen.getByTestId("vault-tab-withdraw"));
    const input = screen.getByPlaceholderText("0.00") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "10" } });
    expect(input.value).toBe("10");

    fireEvent.click(
      screen.getByTestId("vault-withdraw-mode-shares-meridian-usdc")
    );
    expect(
      (screen.getByPlaceholderText("0.00") as HTMLInputElement).value
    ).toBe("");
  });

  it("sends Max in USDC mode down the shares path so no dust is left", async () => {
    mockPositions({ isError: false, data: [POSITION] });
    render(<VaultPanel />);

    fireEvent.click(screen.getByTestId("vault-tab-withdraw"));
    fireEvent.click(screen.getByTestId("vault-withdraw-max-meridian-usdc"));
    fireEvent.click(screen.getByTestId("vault-withdraw-submit-meridian-usdc"));

    await waitFor(() => {
      expect(withdraw).toHaveBeenCalledWith(
        "50.0000000",
        "meridian-usdc",
        "USDC",
        undefined,
        "shares"
      );
    });
  });

  it("does not withdraw more USDC than the position is worth", () => {
    mockPositions({ isError: false, data: [POSITION] });
    render(<VaultPanel />);

    fireEvent.click(screen.getByTestId("vault-tab-withdraw"));
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "100.5" },
    });

    expect(
      screen
        .getByTestId("vault-withdraw-submit-meridian-usdc")
        .hasAttribute("disabled")
    ).toBe(true);
    expect(withdraw).not.toHaveBeenCalled();
  });

  it("shows the no-position message when withdrawing with nothing deposited", () => {
    mockPositions({ isError: false, data: [] });
    render(<VaultPanel />);

    fireEvent.click(screen.getByTestId("vault-tab-withdraw"));
    expect(screen.getByText("vaultPanel.position")).toBeDefined();
    expect(screen.queryByTestId(/^vault-withdraw-submit/)).toBeNull();
  });

  it("lists every position with its vault and the recommended badge on one", () => {
    mockVaultList();
    mockPositions({ isError: false, data: [OTHER_POSITION, POSITION] });
    render(<VaultPanel />);

    const recommended = screen.getByTestId("position-meridian-usdc");
    const other = screen.getByTestId("position-blend-usdc-fixed");
    expect(recommended.textContent).toContain("USDC Vault");
    expect(recommended.textContent).toContain("vaultPanel.recommended");
    expect(other.textContent).toContain("Blend Fixed");
    expect(other.textContent).not.toContain("vaultPanel.recommended");
  });

  it("withdraws a non-recommended position against its own vault", async () => {
    mockVaultList();
    mockPositions({ isError: false, data: [POSITION, OTHER_POSITION] });
    render(<VaultPanel />);

    fireEvent.click(screen.getByTestId("vault-tab-withdraw"));
    const inputs = screen.getAllByPlaceholderText("0.00");
    expect(inputs).toHaveLength(2);
    fireEvent.change(inputs[1]!, { target: { value: "15" } });
    fireEvent.click(
      screen.getByTestId("vault-withdraw-submit-blend-usdc-fixed")
    );

    await waitFor(() => {
      expect(withdraw).toHaveBeenCalledTimes(1);
      expect(withdraw).toHaveBeenCalledWith(
        "15",
        "blend-usdc-fixed",
        "USDC",
        undefined,
        "usdc"
      );
    });
  });

  it("keeps each position's amount separate and checks it against that position's value", () => {
    mockVaultList();
    mockPositions({ isError: false, data: [POSITION, OTHER_POSITION] });
    render(<VaultPanel />);

    fireEvent.click(screen.getByTestId("vault-tab-withdraw"));
    const inputs = screen.getAllByPlaceholderText("0.00") as HTMLInputElement[];
    // 30 is within the 100 USDC of the first position, 45 is over the 40 of
    // the second.
    fireEvent.change(inputs[0]!, { target: { value: "30" } });
    fireEvent.change(inputs[1]!, { target: { value: "45" } });

    expect(inputs[0]!.value).toBe("30");
    expect(
      screen.queryByTestId("withdraw-amount-error-meridian-usdc")
    ).toBeNull();
    expect(
      screen.getByTestId("withdraw-amount-error-blend-usdc-fixed")
    ).toBeDefined();
    expect(
      screen
        .getByTestId("vault-withdraw-submit-blend-usdc-fixed")
        .hasAttribute("disabled")
    ).toBe(true);
    expect(
      screen
        .getByTestId("vault-withdraw-submit-meridian-usdc")
        .hasAttribute("disabled")
    ).toBe(false);
  });

  it("lists a position whose vault is missing from the vault list but cannot withdraw it", () => {
    mockPositions({
      isError: false,
      data: [{ ...POSITION, vaultId: "retired-vault" }],
    });
    render(<VaultPanel />);

    expect(screen.getByTestId("position-retired-vault")).toBeDefined();
    fireEvent.click(screen.getByTestId("vault-tab-withdraw"));
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "10" },
    });
    expect(
      screen
        .getByTestId("vault-withdraw-submit-retired-vault")
        .hasAttribute("disabled")
    ).toBe(true);
    expect(withdraw).not.toHaveBeenCalled();
  });

  it("names the recommended vault as the deposit target", () => {
    mockVaultList();
    mockPositions({ isError: false, data: [OTHER_POSITION] });
    render(<VaultPanel />);

    expect(screen.getByTestId("deposit-target").textContent).toContain(
      "USDC Vault"
    );
  });
});

describe("VaultPanel — over-balance deposit guard (#1063)", () => {
  it("disables deposit submit and shows the error when the amount exceeds the wallet balance", () => {
    mockBalance(10);

    render(<VaultPanel />);

    const amountInput = screen.getByPlaceholderText("0.00");
    fireEvent.change(amountInput, { target: { value: "100" } });

    expect(screen.getByTestId("deposit-amount-error").textContent).toBe(
      "vaultPanel.validation.exceedsBalance"
    );

    const depositButton = screen.getByTestId(
      "vault-deposit-submit"
    ) as HTMLButtonElement;
    expect(depositButton.disabled).toBe(true);
  });

  it("keeps submit enabled when the amount is within the wallet balance", () => {
    mockBalance(100);
    render(<VaultPanel />);

    const amountInput = screen.getByPlaceholderText("0.00");
    fireEvent.change(amountInput, { target: { value: "50" } });

    const depositButton = screen.getByTestId(
      "vault-deposit-submit"
    ) as HTMLButtonElement;
    expect(depositButton.disabled).toBe(false);
  });

  it("fails if VaultPanel forgets to pass availableBalance to DepositTab (regression guard)", () => {
    // If VaultPanel stops wiring `availableBalance` into DepositTab, this
    // test would still see the "disabled" state on a balance-less render —
    // which is exactly the bug #1063 describes. So we assert the error
    // message is shown when balance < amount. That can only happen if the
    // prop is actually passed.
    mockBalance(5);
    render(<VaultPanel />);

    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "100" },
    });

    // The presence of the error proves the balance prop was received.
    expect(screen.getByTestId("deposit-amount-error")).toBeDefined();
  });
});

describe("VaultPanel — network mismatch", () => {
  it("keeps vault data visible and disables deposit and withdrawal signing actions", () => {
    const otherNetwork =
      APP_NETWORK.network === "mainnet" ? "testnet" : "mainnet";
    useWalletStore.setState({ walletNetwork: otherNetwork });
    mockPositions({ isError: false, data: [POSITION] });
    render(<VaultPanel />);

    expect(screen.getByText("vaultPanel.apy")).toBeDefined();
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "10" },
    });
    expect(
      (screen.getByTestId("vault-deposit-submit") as HTMLButtonElement).disabled
    ).toBe(true);

    fireEvent.click(screen.getByTestId("vault-tab-withdraw"));
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "10" },
    });
    expect(
      (
        screen.getByTestId(
          "vault-withdraw-submit-meridian-usdc"
        ) as HTMLButtonElement
      ).disabled
    ).toBe(true);
  });
});

describe("VaultPanel — refetches USDC balance after a successful deposit (#1063)", () => {
  beforeEach(() => {
    // Accept the risk-disclosure so `depositRiskDisclosure.requireAcceptance`
    // runs the callback immediately instead of holding it for a modal.
    window.localStorage.setItem("meridian-risk-disclosure-accepted", "true");
  });

  it("calls refetchBalance() when the deposit succeeds", async () => {
    const refetch = vi.fn();
    mockBalance(100, refetch);
    render(<VaultPanel />);

    // Type a valid amount
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "50" },
    });

    // Submit
    const depositButton = screen.getByTestId("vault-deposit-submit");
    fireEvent.click(depositButton);

    // Wait for handleDeposit's await chain to settle
    await waitFor(() => {
      expect(deposit).toHaveBeenCalledWith(
        "50",
        "meridian-usdc",
        "USDC",
        undefined,
        expect.any(Boolean)
      );
    });

    // The refetch should have fired because the deposit succeeded
    await waitFor(() => {
      expect(refetch).toHaveBeenCalledTimes(1);
    });
  });

  it("does not refetch when the deposit fails", async () => {
    const refetch = vi.fn();
    mockBalance(100, refetch);
    deposit.mockResolvedValueOnce(false);
    render(<VaultPanel />);

    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "50" },
    });
    fireEvent.click(screen.getByTestId("vault-deposit-submit"));

    await waitFor(() => {
      expect(deposit).toHaveBeenCalled();
    });

    expect(refetch).not.toHaveBeenCalled();
  });
});

describe("VaultPanel hero", () => {
  it("shows the APY dial and no TVL, route or network label", () => {
    render(<VaultPanel />);

    expect(screen.getByTestId("apy-dial")).toBeDefined();
    expect(screen.queryByText("vaultPanel.tvl")).toBeNull();
    expect(screen.queryByText("vaultPanel.route")).toBeNull();
    expect(screen.queryByText("vaultPanel.network")).toBeNull();
  });
});

describe("VaultPanel mobile wallet signing notice", () => {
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

  function mockPendingDeposit(awaitingMobileWallet: boolean) {
    vi.mocked(useVaultActions).mockReturnValue({
      deposit,
      withdraw,
      isDepositing: true,
      isWithdrawing: false,
      isSigning: true,
      awaitingMobileWallet,
      cancelPending: vi.fn(),
    } as ReturnType<typeof useVaultActions>);
  }

  beforeEach(() => {
    window.matchMedia = originalMatchMedia;
    window.localStorage.removeItem("meridian-wc-session-topic");
  });

  it("shows the notice for walletconnect and hides it for another wallet", () => {
    mockPendingDeposit(false);
    const { rerender } = render(<VaultPanel />);
    expect(screen.queryByTestId("mobile-wallet-notice")).toBeNull();

    mockPendingDeposit(true);
    rerender(<VaultPanel />);
    expect(screen.getByTestId("mobile-wallet-notice")).toBeTruthy();
  });

  it("shows Open wallet app only under (pointer: coarse) when a session topic exists", () => {
    mockPendingDeposit(true);
    mockPointerCoarse(true);
    window.localStorage.setItem("meridian-wc-session-topic", "topic-xyz");

    const { unmount } = render(<VaultPanel />);
    expect(screen.getByText("walletConnect.openWalletApp")).toBeTruthy();
    unmount();

    window.localStorage.removeItem("meridian-wc-session-topic");
    const { unmount: unmountNoTopic } = render(<VaultPanel />);
    expect(screen.queryByText("walletConnect.openWalletApp")).toBeNull();
    unmountNoTopic();

    mockPointerCoarse(false);
    window.localStorage.setItem("meridian-wc-session-topic", "topic-xyz");
    render(<VaultPanel />);
    expect(screen.queryByText("walletConnect.openWalletApp")).toBeNull();
  });
});
