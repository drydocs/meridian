import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PNG } from "pngjs";
import jsQR from "jsqr";
import { PairingDialog } from "../../components/onboarding/PairingDialog";
import { useToastStore } from "../../store/toast";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

const PAIRING_URI =
  "wc:7f6e504bfad60b485450578e05678ed3e8e8c4751d3c6160be17160d63ec90f9@2?relay-protocol=irn&symKey=587d5484ce2a2a6ee3ba1962fdd7e8588e06200c46823bd18fbd67def96ad303";

function mockMatchMedia(matches: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

describe("PairingDialog", () => {
  const onCancel = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useToastStore.setState({ toasts: [] });
    mockMatchMedia(false);
  });

  it("renders a QR code data URL that decodes to the pairing URI", async () => {
    render(<PairingDialog uri={PAIRING_URI} onCancel={onCancel} />);

    const img = await waitFor(() =>
      screen.getByTestId<HTMLImageElement>("pairing-qr-image")
    );
    expect(img.src.startsWith("data:image/png;base64,")).toBe(true);

    const base64 = img.src.slice("data:image/png;base64,".length);
    const png = PNG.sync.read(Buffer.from(base64, "base64"));
    const decoded = jsQR(
      new Uint8ClampedArray(png.data),
      png.width,
      png.height
    );
    expect(decoded?.data).toBe(PAIRING_URI);
  });

  it("copies the pairing URI to the clipboard and shows a success toast", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      writable: true,
      configurable: true,
      value: { writeText },
    });

    render(<PairingDialog uri={PAIRING_URI} onCancel={onCancel} />);

    fireEvent.click(screen.getByTestId("pairing-copy-link"));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(PAIRING_URI);
    });
    const toasts = useToastStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0].kind).toBe("success");
    expect(toasts[0].message).toBe("walletConnect.pairingLinkCopied");
  });

  it("calls onCancel on Escape and Cancel and returns focus to the opener", () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Connect";
    document.body.appendChild(trigger);
    trigger.focus();

    const { unmount } = render(
      <PairingDialog uri={PAIRING_URI} onCancel={onCancel} />
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("pairing-cancel"));
    expect(onCancel).toHaveBeenCalledTimes(2);

    unmount();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it("renders the Open wallet app anchor when (pointer: coarse) matches and omits it when false", () => {
    mockMatchMedia(true);
    const { unmount } = render(
      <PairingDialog uri={PAIRING_URI} onCancel={onCancel} />
    );

    const anchor = screen.getByTestId<HTMLAnchorElement>(
      "pairing-open-wallet-app"
    );
    expect(anchor.getAttribute("href")).toBe(PAIRING_URI);
    unmount();

    mockMatchMedia(false);
    render(<PairingDialog uri={PAIRING_URI} onCancel={onCancel} />);
    expect(screen.queryByTestId("pairing-open-wallet-app")).toBeNull();
  });
});
