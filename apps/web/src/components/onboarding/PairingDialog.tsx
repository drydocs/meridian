import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Copy, ExternalLink, X } from "lucide-react";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useToastStore } from "../../store/toast";

interface PairingDialogProps {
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

export function PairingDialog({ uri, onCancel }: PairingDialogProps) {
  const { t } = useTranslation();
  const { push } = useToastStore();
  const isCoarsePointer = useMediaQuery("(pointer: coarse)");
  const [qrState, setQrState] = useState<{
    uri: string;
    dataUrl: string | null;
  } | null>(null);
  const qrDataUrl = qrState?.uri === uri ? qrState.dataUrl : null;
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCancelRef = useRef(onCancel);
  useEffect(() => {
    onCancelRef.current = onCancel;
  });

  // Dynamically import qrcode so it stays in a lazy chunk out of the initial bundle.
  useEffect(() => {
    let cancelled = false;
    void import("qrcode")
      .then((QRCode) =>
        QRCode.toDataURL(uri, {
          width: 240,
          margin: 2,
          errorCorrectionLevel: "M",
        })
      )
      .then((dataUrl) => {
        if (!cancelled) setQrState({ uri, dataUrl });
      })
      .catch(() => {
        if (!cancelled) setQrState({ uri, dataUrl: null });
      });
    return () => {
      cancelled = true;
    };
  }, [uri]);

  // Focus management: move focus into the dialog on open and return it to
  // the element that opened it on close.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    const first = dialog?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    (first ?? dialog)?.focus();

    return () => {
      if (opener && opener.isConnected && typeof opener.focus === "function") {
        opener.focus();
      }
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
    } else if (!dialog.contains(active)) {
      event.preventDefault();
      firstEl.focus();
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(uri);
      push("success", t("walletConnect.pairingLinkCopied"));
    } catch {
      push("error", t("walletConnect.pairingCopyFailed"));
    }
  };

  const content = (
    <div
      ref={dialogRef}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 outline-none"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pairing-dialog-title"
    >
      <section
        data-testid="pairing-dialog"
        className="relative w-full max-w-sm rounded-2xl border border-gray-800 bg-deep p-6 space-y-4 shadow-2xl shadow-black/60"
      >
        <button
          type="button"
          data-testid="pairing-dialog-close"
          onClick={onCancel}
          aria-label={t("walletConnect.pairingCancel")}
          title={t("walletConnect.pairingCancel")}
          className="absolute right-4 top-4 text-gray-400 hover:text-paper transition-colors duration-150"
        >
          <X size={18} />
        </button>

        <h3
          id="pairing-dialog-title"
          className="text-base font-semibold text-paper pr-6"
        >
          {t("walletConnect.pairingTitle")}
        </h3>

        <p className="text-sm leading-relaxed text-gray-300">
          {t("walletConnect.pairingDescription")}
        </p>

        {isCoarsePointer && (
          <a
            href={uri}
            data-testid="pairing-open-wallet-app"
            className="flex items-center justify-center gap-2 w-full rounded-xl bg-emerald-600 hover:bg-settled text-white text-sm font-semibold py-2.5 transition-colors duration-150"
          >
            <ExternalLink size={15} />
            {t("walletConnect.openWalletApp")}
          </a>
        )}

        <div className="flex items-center justify-center rounded-xl bg-white p-4">
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={t("walletConnect.pairingQrAlt")}
              data-testid="pairing-qr-image"
              width={240}
              height={240}
              className="w-60 h-60"
            />
          ) : (
            <div
              data-testid="pairing-qr-loading"
              className="w-60 h-60 rounded-lg bg-gray-200 animate-pulse"
              aria-hidden="true"
            />
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="pairing-copy-link"
            onClick={() => void handleCopyLink()}
            className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl border border-gray-700 hover:border-gray-600 text-gray-200 hover:text-paper text-sm font-medium py-2.5 transition-colors duration-150"
          >
            <Copy size={14} />
            {t("walletConnect.pairingCopyLink")}
          </button>
          <button
            type="button"
            data-testid="pairing-cancel"
            onClick={onCancel}
            className="flex-1 rounded-xl border border-gray-700 hover:border-gray-600 text-gray-300 hover:text-paper text-sm font-medium py-2.5 transition-colors duration-150"
          >
            {t("walletConnect.pairingCancel")}
          </button>
        </div>
      </section>
    </div>
  );

  return createPortal(content, document.body);
}
