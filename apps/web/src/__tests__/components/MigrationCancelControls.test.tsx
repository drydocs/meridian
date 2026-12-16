import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MigrationCancelControls } from "../../components/admin/MigrationCancelControls";
import { api } from "../../lib/api";
import { useWalletStore } from "../../store/wallet";

const signAndSubmit = vi.fn();
const onChanged = vi.fn();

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

function connect(connected = true) {
  useWalletStore.setState({
    connected,
    publicKey: connected ? ADMIN : null,
  });
}

function openAndType(text: string) {
  fireEvent.click(screen.getByTestId("migration-cancel-open"));
  fireEvent.change(screen.getByTestId("migration-cancel-input"), {
    target: { value: text },
  });
}

function renderControls() {
  return render(
    <MigrationCancelControls vaultId="meridian-usdc" onChanged={onChanged} />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  connect();
});

describe("MigrationCancelControls", () => {
  it("renders nothing when no wallet is connected", () => {
    connect(false);
    const { container } = renderControls();
    expect(container.innerHTML).toBe("");
  });

  it("keeps the confirm button disabled until CANCEL MIGRATION is typed", () => {
    renderControls();
    openAndType("cancel migration");
    const submit = screen.getByTestId(
      "migration-cancel-submit"
    ) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fireEvent.change(screen.getByTestId("migration-cancel-input"), {
      target: { value: "CANCEL MIGRATION" },
    });
    expect(submit.disabled).toBe(false);
    expect(api.buildCancelMigration).not.toHaveBeenCalled();
  });

  it("builds, signs, submits, links the transaction and refreshes on success", async () => {
    vi.mocked(api.buildCancelMigration).mockResolvedValue({
      xdr: "UNSIGNED",
      fee: "100",
    });
    signAndSubmit.mockResolvedValue("TXHASH");
    renderControls();
    openAndType("CANCEL MIGRATION");

    fireEvent.click(screen.getByTestId("migration-cancel-submit"));

    await waitFor(() =>
      expect(screen.getByTestId("migration-cancel-success")).toBeDefined()
    );
    expect(api.buildCancelMigration).toHaveBeenCalledWith({
      walletAddress: ADMIN,
      vaultId: "meridian-usdc",
    });
    expect(signAndSubmit).toHaveBeenCalledWith("UNSIGNED");
    expect(
      screen.getByTestId("migration-cancel-explorer-link").getAttribute("href")
    ).toMatch(/stellar\.expert\/explorer\/(public|testnet)\/tx\/TXHASH$/);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("shows the failure and lets the admin retry when the build fails", async () => {
    vi.mocked(api.buildCancelMigration).mockRejectedValue(new Error("boom"));
    renderControls();
    openAndType("CANCEL MIGRATION");

    fireEvent.click(screen.getByTestId("migration-cancel-submit"));

    await waitFor(() =>
      expect(screen.getByTestId("migration-cancel-error")).toBeDefined()
    );
    expect(signAndSubmit).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    expect(
      (screen.getByTestId("migration-cancel-submit") as HTMLButtonElement)
        .disabled
    ).toBe(false);
  });

  it("shows the failure when signing is rejected", async () => {
    vi.mocked(api.buildCancelMigration).mockResolvedValue({
      xdr: "UNSIGNED",
      fee: "100",
    });
    signAndSubmit.mockRejectedValue(new Error("declined"));
    renderControls();
    openAndType("CANCEL MIGRATION");

    fireEvent.click(screen.getByTestId("migration-cancel-submit"));

    await waitFor(() =>
      expect(screen.getByTestId("migration-cancel-error")).toBeDefined()
    );
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("closes the confirmation without building anything on cancel", () => {
    renderControls();
    openAndType("CANCEL MIGRATION");
    fireEvent.click(screen.getByText("common.cancel"));
    expect(screen.getByTestId("migration-cancel-open")).toBeDefined();
    expect(api.buildCancelMigration).not.toHaveBeenCalled();
  });
});
