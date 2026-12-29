import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { ServiceStatusPanel } from "../../components/status/ServiceStatusPanel";
import { useSystemStatus } from "../../hooks/useSystemStatus";
import { useVaultState } from "../../hooks/useVaultState";

vi.mock("../../hooks/useSystemStatus", () => ({
  useSystemStatus: vi.fn(),
  isAccrualStale: vi.fn(() => false),
}));

vi.mock("../../hooks/useVaultState", () => ({
  useVaultState: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
    i18n: { language: "en" },
  }),
}));

type StatusReturn = ReturnType<typeof useSystemStatus>;
type VaultReturn = ReturnType<typeof useVaultState>;

function mockStatus(overrides: Partial<StatusReturn>) {
  vi.mocked(useSystemStatus).mockReturnValue({
    status: { api: "operational", keepers: [], checkedAt: null },
    overall: "operational",
    isLoading: false,
    isError: false,
    apiReadiness: {} as never,
    keeperHealth: {} as never,
    ...overrides,
  } as StatusReturn);
}

function mockVault(overrides: Partial<VaultReturn> = {}) {
  vi.mocked(useVaultState).mockReturnValue({
    data: undefined,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
    ...overrides,
  } as unknown as VaultReturn);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockVault();
});

describe("ServiceStatusPanel", () => {
  it("shows the Operational badge when all services are healthy", () => {
    mockStatus({ overall: "operational" });
    render(<ServiceStatusPanel />);

    const badge = screen.getByTestId("overall-state-badge");
    expect(badge.textContent).toContain("status.service.overall.operational");
  });

  it("shows the Degraded badge when the API is degraded", () => {
    mockStatus({
      overall: "degraded",
      status: { api: "degraded", keepers: [], checkedAt: null },
    });
    render(<ServiceStatusPanel />);

    const badge = screen.getByTestId("overall-state-badge");
    expect(badge.textContent).toContain("status.service.overall.degraded");
  });

  it("shows the Outage badge when the API is unreachable", () => {
    mockStatus({
      overall: "outage",
      status: { api: "unreachable", keepers: [], checkedAt: null },
    });
    render(<ServiceStatusPanel />);

    const badge = screen.getByTestId("overall-state-badge");
    expect(badge.textContent).toContain("status.service.overall.outage");
  });

  it("shows an unreachable dot for the API readiness row", () => {
    mockStatus({
      overall: "outage",
      status: { api: "unreachable", keepers: [], checkedAt: null },
    });
    render(<ServiceStatusPanel />);

    const dot = screen.getByTestId("api-readiness-dot");
    expect(dot.className).toContain("bg-red-500");
  });

  it("shows the last run time for each keeper", () => {
    mockStatus({
      overall: "operational",
      status: {
        api: "operational",
        keepers: [
          {
            id: "accrual",
            intervalMs: 60_000,
            lastSuccessMs: Date.now() - 90_000,
            healthy: true,
          },
        ],
        checkedAt: null,
      },
    });
    render(<ServiceStatusPanel />);

    expect(screen.getByTestId("keeper-row-accrual")).toBeDefined();
    expect(screen.getByTestId("keeper-last-run-accrual")).toBeDefined();
  });

  it("shows the stale accrual warning when isAccrualStale returns true", async () => {
    const { isAccrualStale } = await import("../../hooks/useSystemStatus");
    vi.mocked(isAccrualStale).mockReturnValue(true);

    mockStatus({
      overall: "degraded",
      status: {
        api: "operational",
        keepers: [
          {
            id: "accrual",
            intervalMs: 60_000,
            lastSuccessMs: Date.now() - 200_000,
            healthy: false,
          },
        ],
        checkedAt: null,
      },
    });
    render(<ServiceStatusPanel />);

    expect(screen.getByTestId("keeper-stale-accrual")).toBeDefined();
  });

  it("shows the vault paused banner when the vault is paused", () => {
    mockStatus({ overall: "operational" });
    mockVault({
      data: {
        protocol: "blend",
        adapterId: "CXXX",
        totalShares: 100,
        totalAssets: 100,
        paused: true,
      },
    });
    render(<ServiceStatusPanel />);

    expect(screen.getByTestId("vault-paused-banner")).toBeDefined();
    expect(screen.getByText("status.service.vaultPaused")).toBeDefined();
  });

  it("does not show the paused banner when the vault is active", () => {
    mockStatus({ overall: "operational" });
    mockVault({
      data: {
        protocol: "blend",
        adapterId: "CXXX",
        totalShares: 100,
        totalAssets: 100,
        paused: false,
      },
    });
    render(<ServiceStatusPanel />);

    expect(screen.queryByTestId("vault-paused-banner")).toBeNull();
  });

  it("shows a loading skeleton when isLoading is true", () => {
    mockStatus({ isLoading: true });
    render(<ServiceStatusPanel />);

    // Badge placeholder (animate-pulse)
    const panel = screen.getByTestId("service-status-panel");
    expect(panel.querySelectorAll(".animate-pulse").length).toBeGreaterThan(0);
  });
});
