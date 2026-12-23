import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { GovernancePanel } from "../../components/admin/GovernancePanel";
import { useGovernanceState } from "../../hooks/useGovernanceState";
import { api } from "../../lib/api";
import { useWalletStore } from "../../store/wallet";
import type { AdminGovernanceState } from "../../lib/api";

// The real cancel controls, so the panel and controls are exercised together.
const signAndSubmit = vi.fn();

vi.mock("../../hooks/useGovernanceState", () => ({
  useGovernanceState: vi.fn(),
}));

vi.mock("../../hooks/useSignAndSubmit", () => ({
  useSignAndSubmit: () => ({ signAndSubmit }),
}));

vi.mock("../../lib/api", () => ({
  api: { buildCancelMigration: vi.fn() },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { text?: string }) =>
      opts?.text ? `${key}:${opts.text}` : key,
    i18n: { language: "en" },
  }),
}));

const ADMIN = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const withMigration: AdminGovernanceState = {
  migration: {
    adapter: "CTARGETAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    snapshotAssets: "12500000000",
    ledgerSeq: 1_000,
    executableLedger: 18_280,
    currentLedger: 9_640,
    status: "cooling",
    adapterRecognised: true,
  },
  pendingAdmin: null,
  totalDepositCap: "0",
  depositCap: "0",
};

const cleared: AdminGovernanceState = { ...withMigration, migration: null };

function mockState(data: AdminGovernanceState, refetch: () => void) {
  vi.mocked(useGovernanceState).mockReturnValue({
    data,
    isLoading: false,
    isError: false,
    refetch,
  } as unknown as ReturnType<typeof useGovernanceState>);
}

beforeEach(() => {
  vi.clearAllMocks();
  useWalletStore.setState({ connected: true, publicKey: ADMIN });
  vi.mocked(api.buildCancelMigration).mockResolvedValue({
    xdr: "UNSIGNED",
    fee: "100",
  });
  signAndSubmit.mockResolvedValue("TXHASH");
});

describe("GovernancePanel after a cancel", () => {
  it("keeps the confirmation and explorer link once the refetch clears the migration", async () => {
    // The refetch finds no migration, which unmounts the cancel controls.
    const refetch: () => void = vi.fn(() => mockState(cleared, refetch));
    mockState(withMigration, refetch);
    const { rerender } = render(<GovernancePanel />);

    fireEvent.click(screen.getByTestId("migration-cancel-open"));
    fireEvent.change(screen.getByTestId("migration-cancel-input"), {
      target: { value: "CANCEL MIGRATION" },
    });
    fireEvent.click(screen.getByTestId("migration-cancel-submit"));

    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    rerender(<GovernancePanel />);

    // The controls are gone with the migration...
    expect(screen.getByTestId("governance-migration-none")).toBeDefined();
    expect(screen.queryByTestId("migration-cancel-open")).toBeNull();
    // ...but the operator can still see the outcome and the transaction.
    expect(screen.getByTestId("migration-cancel-success")).toBeDefined();
    expect(
      screen.getByTestId("migration-cancel-explorer-link").getAttribute("href")
    ).toMatch(/stellar\.expert\/explorer\/(public|testnet)\/tx\/TXHASH$/);

    fireEvent.click(screen.getByTestId("migration-cancel-dismiss"));
    expect(screen.queryByTestId("migration-cancel-success")).toBeNull();
  });
});
