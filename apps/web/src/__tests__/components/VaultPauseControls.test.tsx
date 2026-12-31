import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { VaultPauseControls } from "../../components/admin/VaultPauseControls";
import { api } from "../../lib/api";
import { useWalletStore } from "../../store/wallet";

const signAndSubmit = vi.fn();
const onChanged = vi.fn();

vi.mock("../../hooks/useSignAndSubmit", () => ({
  useSignAndSubmit: () => ({ signAndSubmit }),
}));

vi.mock("../../lib/api", () => ({
  api: { buildSetPaused: vi.fn() },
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

function renderControls(paused = false) {
  return render(
    <VaultPauseControls
      vaultId="meridian-usdc"
      vaultAsset="USDC"
      vaultContractId="CABC1234567890ABCDEF1234567890ABCDEF1234567890ABCDEF123456"
      paused={paused}
      onChanged={onChanged}
    />
  );
}

function openAndType(text: string) {
  fireEvent.click(screen.getByTestId("vault-pause-open"));
  fireEvent.change(screen.getByTestId("vault-pause-input"), {
    target: { value: text },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  connect();
});

describe("VaultPauseControls", () => {
  it("renders nothing when no wallet is connected", () => {
    connect(false);
    const { container } = renderControls();

    expect(container.innerHTML).toBe("");
    expect(api.buildSetPaused).not.toHaveBeenCalled();
  });

  it("offers pause on an active vault and unpause on a paused one", () => {
    const { unmount } = renderControls(false);
    expect(screen.getByTestId("vault-pause-open").textContent).toBe(
      "admin.vaultState.pause"
    );
    unmount();

    renderControls(true);
    expect(screen.getByTestId("vault-pause-open").textContent).toBe(
      "admin.vaultState.unpause"
    );
  });

  it("keeps the confirm button disabled until the exact phrase is typed", () => {
    renderControls(false);
    openAndType("pause");

    expect(
      (screen.getByTestId("vault-pause-submit") as HTMLButtonElement).disabled
    ).toBe(true);

    fireEvent.change(screen.getByTestId("vault-pause-input"), {
      target: { value: "PAUSE" },
    });
    expect(
      (screen.getByTestId("vault-pause-submit") as HTMLButtonElement).disabled
    ).toBe(false);
    expect(api.buildSetPaused).not.toHaveBeenCalled();
  });

  it("requires UNPAUSE to resume a paused vault", () => {
    renderControls(true);
    openAndType("PAUSE");

    expect(
      (screen.getByTestId("vault-pause-submit") as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it("builds, signs, submits, links the transaction and refreshes on success", async () => {
    vi.mocked(api.buildSetPaused).mockResolvedValue({
      xdr: "UNSIGNED",
      fee: "100",
    });
    signAndSubmit.mockResolvedValue("TXHASH");
    renderControls(false);
    openAndType("PAUSE");

    fireEvent.click(screen.getByTestId("vault-pause-submit"));

    await waitFor(() =>
      expect(screen.getByTestId("vault-pause-success")).toBeDefined()
    );
    expect(api.buildSetPaused).toHaveBeenCalledWith({
      walletAddress: ADMIN,
      vaultId: "meridian-usdc",
      paused: true,
    });
    expect(signAndSubmit).toHaveBeenCalledWith("UNSIGNED");
    expect(
      screen.getByTestId("vault-pause-explorer-link").getAttribute("href")
    ).toMatch(/stellar\.expert\/explorer\/(public|testnet)\/tx\/TXHASH$/);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("requests an unpause for a paused vault", async () => {
    vi.mocked(api.buildSetPaused).mockResolvedValue({
      xdr: "UNSIGNED",
      fee: "100",
    });
    signAndSubmit.mockResolvedValue("TXHASH");
    renderControls(true);
    openAndType("UNPAUSE");

    fireEvent.click(screen.getByTestId("vault-pause-submit"));

    await waitFor(() => expect(signAndSubmit).toHaveBeenCalled());
    expect(api.buildSetPaused).toHaveBeenCalledWith(
      expect.objectContaining({ paused: false })
    );
  });

  it("shows the failure and lets the admin retry when the build fails", async () => {
    vi.mocked(api.buildSetPaused).mockRejectedValue(new Error("boom"));
    renderControls(false);
    openAndType("PAUSE");

    fireEvent.click(screen.getByTestId("vault-pause-submit"));

    await waitFor(() =>
      expect(screen.getByTestId("vault-pause-error")).toBeDefined()
    );
    expect(signAndSubmit).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    expect(
      (screen.getByTestId("vault-pause-submit") as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("shows the failure when signing is rejected", async () => {
    vi.mocked(api.buildSetPaused).mockResolvedValue({
      xdr: "UNSIGNED",
      fee: "100",
    });
    signAndSubmit.mockRejectedValue(new Error("declined"));
    renderControls(false);
    openAndType("PAUSE");

    fireEvent.click(screen.getByTestId("vault-pause-submit"));

    await waitFor(() =>
      expect(screen.getByTestId("vault-pause-error")).toBeDefined()
    );
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("closes the confirmation without building anything on cancel", () => {
    renderControls(false);
    openAndType("PAUSE");

    fireEvent.click(screen.getByText("common.cancel"));

    expect(screen.getByTestId("vault-pause-open")).toBeDefined();
    expect(api.buildSetPaused).not.toHaveBeenCalled();
  });
});
