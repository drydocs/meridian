import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { GovernancePanel } from "../../components/admin/GovernancePanel";
import { useGovernanceState } from "../../hooks/useGovernanceState";
import type { AdminGovernanceState } from "../../lib/api";

vi.mock("../../hooks/useGovernanceState", () => ({
  useGovernanceState: vi.fn(),
}));

vi.mock("../../components/admin/MigrationCancelControls", () => ({
  MigrationCancelControls: () => <div data-testid="cancel-controls" />,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts?.ledgers !== undefined
        ? `${key}:${opts.ledgers}:${opts.duration}`
        : key,
    i18n: { language: "en" },
  }),
}));

const TARGET = "CTARGETAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const refetch = vi.fn();

const base: AdminGovernanceState = {
  migration: null,
  pendingAdmin: null,
  totalDepositCap: "0",
  depositCap: "0",
};

const migration = {
  adapter: TARGET,
  snapshotAssets: "12500000000",
  ledgerSeq: 1_000,
  executableLedger: 18_280,
  currentLedger: 9_640,
  status: "cooling" as const,
  adapterRecognised: true,
};

function mock(overrides: Record<string, unknown>) {
  vi.mocked(useGovernanceState).mockReturnValue({
    data: undefined,
    isLoading: false,
    isError: false,
    refetch,
    ...overrides,
  } as unknown as ReturnType<typeof useGovernanceState>);
}

beforeEach(() => vi.clearAllMocks());

describe("GovernancePanel", () => {
  it("shows an error state with a retry button", () => {
    mock({ isError: true });
    render(<GovernancePanel />);
    expect(screen.getByText("admin.governance.loadError")).toBeDefined();
    fireEvent.click(screen.getByText("common.retry"));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("renders the none state: no migration, no nominee, uncapped", () => {
    mock({ data: base });
    render(<GovernancePanel />);
    expect(screen.getByTestId("governance-migration-none")).toBeDefined();
    expect(screen.queryByTestId("cancel-controls")).toBeNull();
    expect(screen.getByTestId("governance-pending-admin").textContent).toBe(
      "admin.governance.none"
    );
    expect(screen.getByTestId("governance-total-cap").textContent).toBe(
      "admin.governance.uncapped"
    );
  });

  it("renders the cooling state with a ledger countdown and cancel controls", () => {
    mock({ data: { ...base, migration } });
    render(<GovernancePanel />);
    expect(screen.getByTestId("governance-migration-status").textContent).toBe(
      "admin.governance.status.cooling"
    );
    // 8,640 ledgers left at 5s each is 12 hours.
    expect(screen.getByTestId("governance-countdown").textContent).toBe(
      "admin.governance.remainingValue:8640:12h"
    );
    expect(screen.getByTestId("governance-target").title).toBe(TARGET);
    expect(screen.queryByTestId("governance-unrecognised")).toBeNull();
    expect(screen.getByTestId("cancel-controls")).toBeDefined();
  });

  it("renders the ready state with no countdown", () => {
    mock({
      data: {
        ...base,
        migration: { ...migration, currentLedger: 18_280, status: "ready" },
      },
    });
    render(<GovernancePanel />);
    expect(screen.getByTestId("governance-migration-status").textContent).toBe(
      "admin.governance.status.ready"
    );
    expect(screen.getByTestId("governance-countdown").textContent).toBe(
      "admin.governance.readyNow"
    );
    expect(screen.getByTestId("cancel-controls")).toBeDefined();
  });

  it("flags a target that is not a configured adapter", () => {
    mock({
      data: { ...base, migration: { ...migration, adapterRecognised: false } },
    });
    render(<GovernancePanel />);
    expect(screen.getByTestId("governance-unrecognised").textContent).toBe(
      "admin.governance.unrecognised"
    );
  });

  it("shows a pending admin nominee and finite caps", () => {
    mock({
      data: {
        ...base,
        pendingAdmin: "GNOMINEE",
        totalDepositCap: "50000000000",
        depositCap: "50000000000",
      },
    });
    render(<GovernancePanel />);
    expect(screen.getByTestId("governance-pending-admin").textContent).toBe(
      "GNOMINEE"
    );
    expect(screen.getByTestId("governance-total-cap").textContent).toBe(
      "5,000.00"
    );
    expect(screen.getByTestId("governance-deposit-cap").textContent).toBe(
      "5,000.00"
    );
  });
});
