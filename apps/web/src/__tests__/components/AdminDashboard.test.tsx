import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { AdminDashboard } from "../../pages/AdminDashboard";

vi.mock("../../components/admin/KeeperHealthPanel", () => ({
  KeeperHealthPanel: () => <div data-testid="keeper-health-panel" />,
}));
vi.mock("../../components/admin/VaultStatePanel", () => ({
  VaultStatePanel: ({ vaultId }: { vaultId: string }) => (
    <div data-testid="vault-state-panel">{vaultId}</div>
  ),
}));
vi.mock("../../components/admin/GovernancePanel", () => ({
  GovernancePanel: () => <div data-testid="governance-panel" />,
}));
vi.mock("../../components/admin/TreasuryPanel", () => ({
  TreasuryPanel: () => <div data-testid="treasury-panel" />,
}));
vi.mock("../../components/dashboard/AdminActionHistory", () => ({
  AdminActionHistory: ({ vaultId }: { vaultId: string }) => (
    <div data-testid="admin-action-history">{vaultId}</div>
  ),
}));
type VaultList = { vaults: { id: string; asset: string; label: string }[] };
const vaultsMock = vi.hoisted(() => ({
  data: undefined as VaultList | undefined,
}));
vi.mock("../../hooks/useVaults", () => ({
  useVaults: () => ({ data: vaultsMock.data }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  withTranslation: () => (WrappedComponent: any) => {
    function Wrapped(props: Record<string, unknown>) {
      return <WrappedComponent {...props} t={(key: string) => key} />;
    }
    return Wrapped;
  },
}));

function expectSelected(vaultId: string) {
  expect(screen.getByTestId("vault-state-panel").textContent).toBe(vaultId);
  expect(screen.getByTestId("admin-action-history").textContent).toBe(vaultId);
}

describe("AdminDashboard", () => {
  beforeEach(() => {
    vaultsMock.data = undefined;
    window.history.replaceState({}, "", "/admin");
  });

  it("renders the keeper health, vault state, treasury, and admin history panels", () => {
    render(<AdminDashboard />);

    expect(screen.getByTestId("keeper-health-panel")).toBeDefined();
    expect(screen.getByTestId("vault-state-panel")).toBeDefined();
    expect(screen.getByTestId("governance-panel")).toBeDefined();
    expect(screen.getByTestId("treasury-panel")).toBeDefined();
    expect(screen.getByTestId("admin-action-history")).toBeDefined();
  });

  it("follows the selector and back/forward navigation", () => {
    vaultsMock.data = {
      vaults: [
        { id: "blend-usdc-fixed", asset: "USDC", label: "Fixed Pool" },
        { id: "meridian-usdc", asset: "USDC", label: "USDC Vault" },
      ],
    };

    render(<AdminDashboard />);
    expectSelected("meridian-usdc");

    act(() => {
      fireEvent.change(screen.getByRole("combobox"), {
        target: { value: "blend-usdc-fixed" },
      });
    });
    expectSelected("blend-usdc-fixed");

    act(() => {
      window.history.replaceState({}, "", "/admin");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expectSelected("meridian-usdc");
  });
});
