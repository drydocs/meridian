import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { WithdrawTab } from "../../components/dashboard/WithdrawTab";

const quoteState = vi.hoisted(() => ({
  data: undefined as
    | {
        grossAssets: string | null;
        availableLiquidity: string | null;
        isLiquidityExceeded: boolean;
      }
    | undefined,
  isFetching: false,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

vi.mock("../../hooks/useTransactionQuote", () => ({
  useTransactionQuote: () => quoteState,
}));

vi.mock("../../store/wallet", () => ({
  useWalletStore: (selector: (state: { publicKey: string }) => unknown) =>
    selector({ publicKey: "GTEST" }),
}));

const VAULT = {
  id: "meridian-usdc",
  protocol: "meridian" as const,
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

const onAmountChange = vi.fn();
const onAmountKeyDown = vi.fn();
const onSubmit = vi.fn();

function renderWithdrawTab(
  overrides: Partial<Parameters<typeof WithdrawTab>[0]> = {}
) {
  return render(
    <WithdrawTab
      amount=""
      mode="shares"
      onAmountChange={onAmountChange}
      onAmountKeyDown={onAmountKeyDown}
      vault={VAULT}
      position={POSITION}
      hasPosition={true}
      isWithdrawing={false}
      onSubmit={onSubmit}
      {...overrides}
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  quoteState.data = undefined;
});

describe("WithdrawTab", () => {
  it("shows the no-position message when hasPosition is false", () => {
    renderWithdrawTab({ hasPosition: false, position: undefined });

    expect(screen.getByText("vaultPanel.position")).toBeDefined();
    expect(screen.queryByTestId("vault-withdraw-submit")).toBeNull();
  });

  it("calls onAmountChange with the max shares when the Max button is clicked", () => {
    renderWithdrawTab();

    fireEvent.click(screen.getByTestId("vault-withdraw-max"));

    expect(onAmountChange).toHaveBeenCalledWith("50.0000000");
  });

  it("renders the Max label through the translation key", () => {
    renderWithdrawTab();

    expect(screen.getByTestId("vault-withdraw-max").textContent).toBe(
      "vaultPanel.max: 50.00"
    );
  });

  it("calls onSubmit when the withdraw button is clicked", () => {
    renderWithdrawTab({ amount: "10" });

    fireEvent.click(screen.getByTestId("vault-withdraw-submit"));

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("disables the submit button when amount is zero", () => {
    renderWithdrawTab({ amount: "0" });
    expect(screen.getByTestId("vault-withdraw-submit")).toHaveProperty(
      "disabled",
      true
    );
  });

  it("disables the submit button when amount is negative", () => {
    renderWithdrawTab({ amount: "-1" });
    expect(screen.getByTestId("vault-withdraw-submit")).toHaveProperty(
      "disabled",
      true
    );
  });

  it("disables the submit button when amount exceeds available shares", () => {
    renderWithdrawTab({ amount: "999" });

    const button = screen.getByTestId("vault-withdraw-submit");
    expect(button).toHaveProperty("disabled", true);
  });

  it("disables the submit button when isWithdrawing is true", () => {
    renderWithdrawTab({ amount: "10", isWithdrawing: true });

    const button = screen.getByTestId("vault-withdraw-submit");
    expect(button).toHaveProperty("disabled", true);
    expect(screen.getByText("vaultPanel.waiting")).toBeDefined();
  });

  it("calls onAmountChange when the input value changes", () => {
    renderWithdrawTab();

    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "15" },
    });

    expect(onAmountChange).toHaveBeenCalledWith("15");
  });
});

describe("WithdrawTab idSuffix", () => {
  it("suffixes the control ids so several positions can render together", () => {
    render(
      <WithdrawTab
        amount="500"
        mode="shares"
        onAmountChange={vi.fn()}
        onAmountKeyDown={vi.fn()}
        vault={VAULT}
        idSuffix="meridian-usdc"
        position={POSITION}
        hasPosition
        isWithdrawing={false}
        isSigning
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
      />
    );
    expect(
      screen.getByTestId("vault-withdraw-max-meridian-usdc")
    ).toBeDefined();
    expect(
      screen.getByTestId("vault-withdraw-submit-meridian-usdc")
    ).toBeDefined();
    expect(
      screen.getByTestId("vault-withdraw-cancel-meridian-usdc")
    ).toBeDefined();
    expect(
      screen.getByTestId("withdraw-amount-error-meridian-usdc")
    ).toBeDefined();
  });
});

describe("WithdrawTab modes", () => {
  it("disables an over-liquidity withdrawal and explains the current limit", () => {
    quoteState.data = {
      grossAssets: "5.0000001",
      availableLiquidity: "5",
      isLiquidityExceeded: false,
    };
    renderWithdrawTab({ mode: "usdc", amount: "5" });

    expect(screen.getByTestId("withdraw-liquidity-error").textContent).toBe(
      "vaultActions.onlyWithdrawable"
    );
    expect(screen.getByTestId("vault-withdraw-submit").hasAttribute("disabled"))
      .toBe(true);
  });

  it("blocks exact withdrawals when the quote cannot simulate above available liquidity", () => {
    quoteState.data = {
      grossAssets: null,
      availableLiquidity: "4",
      isLiquidityExceeded: true,
    };
    renderWithdrawTab({ mode: "usdc", amount: "5" });

    expect(screen.getByTestId("withdraw-liquidity-error").textContent).toBe(
      "vaultActions.onlyWithdrawable"
    );
    expect(
      screen.getByTestId("vault-withdraw-submit").hasAttribute("disabled")
    ).toBe(true);
  });

  const onModeChange = vi.fn();

  it("receives an exact USDC amount by default", () => {
    render(
      <WithdrawTab
        amount=""
        onAmountChange={onAmountChange}
        onAmountKeyDown={onAmountKeyDown}
        vault={VAULT}
        position={POSITION}
        hasPosition
        isWithdrawing={false}
        onSubmit={onSubmit}
      />
    );

    expect(
      screen
        .getByTestId("vault-withdraw-mode-usdc")
        .getAttribute("aria-pressed")
    ).toBe("true");
    expect(
      screen
        .getByTestId("vault-withdraw-mode-shares")
        .getAttribute("aria-pressed")
    ).toBe("false");
    expect(screen.getByText("USDC")).toBeDefined();
    expect(screen.queryByText("mUSDC")).toBeNull();
  });

  it("labels the toggle options through translation keys", () => {
    renderWithdrawTab({ mode: "usdc" });

    expect(screen.getByTestId("vault-withdraw-mode-usdc").textContent).toBe(
      "vaultPanel.withdrawMode.usdc"
    );
    expect(screen.getByTestId("vault-withdraw-mode-shares").textContent).toBe(
      "vaultPanel.withdrawMode.shares"
    );
  });

  it("reports the other mode when it is chosen", () => {
    renderWithdrawTab({ mode: "usdc", onModeChange });

    fireEvent.click(screen.getByTestId("vault-withdraw-mode-shares"));
    expect(onModeChange).toHaveBeenCalledWith("shares");

    onModeChange.mockClear();
    fireEvent.click(screen.getByTestId("vault-withdraw-mode-usdc"));
    expect(onModeChange).not.toHaveBeenCalled();
  });

  it("USDC mode: Max fills the position's USDC value", () => {
    renderWithdrawTab({ mode: "usdc" });

    fireEvent.click(screen.getByTestId("vault-withdraw-max"));

    expect(onAmountChange).toHaveBeenCalledWith("100.0000000");
    expect(screen.getByTestId("vault-withdraw-max").textContent).toBe(
      "vaultPanel.max: 100.00"
    );
  });

  it("USDC mode: accepts more than the share count but not more than the value", () => {
    // 60 exceeds the 50 shares but is within the 100 USDC position value.
    const { unmount } = renderWithdrawTab({ mode: "usdc", amount: "60" });
    expect(screen.getByTestId("vault-withdraw-submit")).toHaveProperty(
      "disabled",
      false
    );
    unmount();

    renderWithdrawTab({ mode: "usdc", amount: "101" });
    expect(screen.getByTestId("vault-withdraw-submit")).toHaveProperty(
      "disabled",
      true
    );
    expect(screen.getByTestId("withdraw-amount-error").textContent).toBe(
      "vaultPanel.validation.exceedsPosition"
    );
  });

  it("shares mode: Max fills the share count and the limit is the share count", () => {
    const { unmount } = renderWithdrawTab({ mode: "shares", amount: "60" });
    expect(screen.getByTestId("vault-withdraw-submit")).toHaveProperty(
      "disabled",
      true
    );
    unmount();

    renderWithdrawTab({ mode: "shares" });
    fireEvent.click(screen.getByTestId("vault-withdraw-max"));
    expect(onAmountChange).toHaveBeenCalledWith("50.0000000");
    expect(screen.getByText("mUSDC")).toBeDefined();
  });

  it("suffixes the toggle ids per position", () => {
    renderWithdrawTab({ idSuffix: "meridian-usdc" });
    expect(
      screen.getByTestId("vault-withdraw-mode-usdc-meridian-usdc")
    ).toBeDefined();
    expect(
      screen.getByTestId("vault-withdraw-mode-shares-meridian-usdc")
    ).toBeDefined();
  });
});
