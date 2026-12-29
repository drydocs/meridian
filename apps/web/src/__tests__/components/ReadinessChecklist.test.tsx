import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  ReadinessChecklist,
  type DepositReadinessProps,
} from "../../components/dashboard/ReadinessChecklist";
import { DepositTab } from "../../components/dashboard/DepositTab";
import en from "../../../messages/en.json";

function lookupKey(obj: Record<string, unknown>, path: string): string {
  const parts = path.split(".");
  let current: unknown = obj;
  for (const part of parts) {
    if (current && typeof current === "object" && part in current) {
      current = (current as Record<string, unknown>)[part];
    } else {
      return path;
    }
  }
  return typeof current === "string" ? current : path;
}

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      let str = lookupKey(en as unknown as Record<string, unknown>, key);
      if (opts) {
        for (const [k, v] of Object.entries(opts)) {
          str = str.replace(new RegExp(`\\{\\{${k}\\}\\}`, "g"), String(v));
        }
      }
      return str;
    },
    i18n: { language: "en" },
  }),
}));

const READY_DATA: NonNullable<DepositReadinessProps["data"]> = {
  usdc: {
    hasTrustline: true,
    heldBalance: 100,
    sellingLiabilities: 0,
    availableBalance: 100,
  },
  musdc: {
    hasTrustline: true,
  },
  xlm: {
    balance: 10,
    reserve: 2,
    availableForFees: 8,
    isReady: true,
    needed: 0,
  },
};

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

function renderChecklist(overrides: Partial<DepositReadinessProps> = {}) {
  const props: DepositReadinessProps = {
    status: "ready",
    data: READY_DATA,
    riskDisclosureAccepted: true,
    onRetry: vi.fn(),
    onAddTrustline: vi.fn(),
    isAddingTrustline: false,
    onOpenRiskDisclosure: vi.fn(),
    ...overrides,
  };
  return { ...render(<ReadinessChecklist {...props} />), props };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ReadinessChecklist", () => {
  it("shows all five items as ready for a funded, configured wallet", () => {
    renderChecklist();

    expect(
      screen
        .getByTestId("readiness-item-usdcBalance")
        .getAttribute("data-state")
    ).toBe("ready");
    expect(
      screen
        .getByTestId("readiness-item-usdcTrustline")
        .getAttribute("data-state")
    ).toBe("ready");
    expect(
      screen
        .getByTestId("readiness-item-musdcTrustline")
        .getAttribute("data-state")
    ).toBe("ready");
    expect(
      screen.getByTestId("readiness-item-xlmFees").getAttribute("data-state")
    ).toBe("ready");
    expect(
      screen
        .getByTestId("readiness-item-riskDisclosure")
        .getAttribute("data-state")
    ).toBe("ready");
  });

  it("shows Add trustline button for missing USDC and mUSDC trustlines", () => {
    const onAddTrustline = vi.fn();
    renderChecklist({
      onAddTrustline,
      data: {
        ...READY_DATA,
        usdc: { ...READY_DATA.usdc, hasTrustline: false },
        musdc: { hasTrustline: false },
      },
    });

    const addUsdc = screen.getByTestId("readiness-add-usdc-trustline");
    const addMusdc = screen.getByTestId("readiness-add-musdc-trustline");
    expect(addUsdc.textContent).toBe("Add trustline");
    expect(addMusdc.textContent).toBe("Add trustline");

    fireEvent.click(addUsdc);
    expect(onAddTrustline).toHaveBeenCalledTimes(1);
  });

  it("shows prompt to send USDC when held balance is 0", () => {
    renderChecklist({
      data: {
        ...READY_DATA,
        usdc: {
          hasTrustline: true,
          heldBalance: 0,
          sellingLiabilities: 0,
          availableBalance: 0,
        },
      },
    });

    expect(screen.getByText("Send USDC to your wallet first.")).toBeDefined();
    expect(
      screen
        .getByTestId("readiness-item-usdcBalance")
        .getAttribute("data-state")
    ).toBe("blocked");
  });

  it("shows open sell offers with 0 available and no prompt to fund wallet when 10 USDC is fully committed", () => {
    renderChecklist({
      data: {
        ...READY_DATA,
        usdc: {
          hasTrustline: true,
          heldBalance: 10,
          sellingLiabilities: 10,
          availableBalance: 0,
        },
      },
    });

    expect(
      screen.getByText("10 USDC held in open sell offers. 0 available")
    ).toBeDefined();
    expect(screen.queryByText("Send USDC to your wallet first.")).toBeNull();
    expect(
      screen
        .getByTestId("readiness-item-usdcBalance")
        .getAttribute("data-state")
    ).toBe("blocked");
  });

  it("shows 3 available when 10 USDC has 7 committed to open sell offers", () => {
    renderChecklist({
      data: {
        ...READY_DATA,
        usdc: {
          hasTrustline: true,
          heldBalance: 10,
          sellingLiabilities: 7,
          availableBalance: 3,
        },
      },
    });

    expect(
      screen.getByText("7 USDC held in open sell offers. 3 available")
    ).toBeDefined();
    expect(screen.queryByText("Send USDC to your wallet first.")).toBeNull();
    expect(
      screen
        .getByTestId("readiness-item-usdcBalance")
        .getAttribute("data-state")
    ).toBe("ready");
  });

  it("shows how much more XLM is needed when below 1 XLM above reserve", () => {
    renderChecklist({
      data: {
        ...READY_DATA,
        xlm: {
          balance: 2.5,
          reserve: 2,
          availableForFees: 0.5,
          isReady: false,
          needed: 0.5,
        },
      },
    });

    expect(
      screen.getByText("Need 0.5 more XLM above account reserve for fees.")
    ).toBeDefined();
    expect(
      screen.getByTestId("readiness-item-xlmFees").getAttribute("data-state")
    ).toBe("blocked");
  });

  it("shows loading state distinct from zero balance", () => {
    renderChecklist({ status: "loading", data: undefined });

    expect(
      screen
        .getByTestId("readiness-item-usdcBalance")
        .getAttribute("data-state")
    ).toBe("loading");
    expect(screen.queryByText("Send USDC to your wallet first.")).toBeNull();
    expect(screen.queryByTestId("readiness-retry")).toBeNull();
  });

  it("shows unknown state with retry control on Horizon failure", () => {
    const onRetry = vi.fn();
    renderChecklist({ status: "error", data: undefined, onRetry });

    expect(
      screen
        .getByTestId("readiness-item-usdcBalance")
        .getAttribute("data-state")
    ).toBe("unknown");
    expect(screen.queryByText("Send USDC to your wallet first.")).toBeNull();

    const retry = screen.getByTestId("readiness-retry");
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("opens the risk disclosure modal when unaccepted", () => {
    const onOpenRiskDisclosure = vi.fn();
    renderChecklist({
      riskDisclosureAccepted: false,
      onOpenRiskDisclosure,
    });

    const btn = screen.getByTestId("readiness-open-risk-disclosure");
    fireEvent.click(btn);
    expect(onOpenRiskDisclosure).toHaveBeenCalledTimes(1);
  });

  it("states which item blocks a deposit in DepositTab", () => {
    render(
      <DepositTab
        amount="10"
        onAmountChange={vi.fn()}
        onAmountKeyDown={vi.fn()}
        bestVault={VAULT}
        isDepositing={false}
        onSubmit={vi.fn()}
        availableBalance={100}
        readiness={{
          status: "ready",
          data: {
            ...READY_DATA,
            musdc: { hasTrustline: false },
          },
          riskDisclosureAccepted: true,
          onRetry: vi.fn(),
          onAddTrustline: vi.fn(),
          onOpenRiskDisclosure: vi.fn(),
        }}
      />
    );

    expect(screen.getByTestId("deposit-blocked-reason").textContent).toContain(
      "mUSDC trustline"
    );
    expect(screen.getByTestId("vault-deposit-submit")).toHaveProperty(
      "disabled",
      true
    );
  });
});
