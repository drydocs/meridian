import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, Check, X } from "lucide-react";

interface WalletConnectPairingDialogProps {
  uri: string;
  onCancel: () => void;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

export function WalletConnectPairingDialog({
  uri,
  onCancel,
}: WalletConnectPairingDialogProps) {
  const [copied, setCopied] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCancelRef = useRef(onCancel);
  useEffect(() => {
    onCancelRef.current = onCancel;
  });

  useEffect(() => {
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const dialog = dialogRef.current;
    const first = dialog?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    (first ?? dialog)?.focus();

    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, []);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onCancelRef.current();
      return;
    }
    if (event.key !== "Tab") return;

    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
    );
    if (focusable.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const firstEl = focusable[0];
    const lastEl = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === firstEl || active === dialog)) {
      event.preventDefault();
      lastEl.focus();
    } else if (!event.shiftKey && active === lastEl) {
      event.preventDefault();
      firstEl.focus();
    }
  };

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(uri);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onKeyDown={handleKeyDown}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="walletconnect-pairing-title"
        aria-describedby="walletconnect-pairing-description"
        data-testid="walletconnect-pairing-dialog"
        tabIndex={-1}
        className="w-full max-w-md rounded-2xl border border-gray-800 bg-deep p-6 text-paper shadow-2xl focus:outline-none"
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <h2
            id="walletconnect-pairing-title"
            className="text-lg font-semibold text-paper"
          >
            Connect Mobile Wallet
          </h2>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close pairing dialog"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-gray-400 hover:bg-gray-800 hover:text-paper focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:outline-none"
          >
            <X size={18} />
          </button>
        </div>

        <p
          id="walletconnect-pairing-description"
          className="mb-4 text-sm text-gray-300"
        >
          Open your Stellar mobile wallet and scan or paste the WalletConnect
          pairing URI below to approve the connection.
        </p>

        <div className="mb-4 rounded-xl border border-gray-800 bg-night/80 p-3">
          <p
            data-testid="walletconnect-pairing-uri"
            className="break-all font-mono text-xs text-gray-200 select-all"
          >
            {uri}
          </p>
        </div>

        <div className="flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={() => void handleCopy()}
            data-testid="walletconnect-pairing-copy"
            className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-gray-700 px-4 py-2 text-sm font-medium text-gray-200 hover:border-gray-600 hover:text-paper focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:outline-none"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? "Copied" : "Copy URI"}
          </button>
          <button
            type="button"
            onClick={onCancel}
            data-testid="walletconnect-pairing-cancel"
            className="inline-flex min-h-11 items-center rounded-lg bg-gray-800 px-4 py-2 text-sm font-medium text-paper hover:bg-gray-700 focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:outline-none"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
