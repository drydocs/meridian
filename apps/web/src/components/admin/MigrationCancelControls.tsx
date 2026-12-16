import { useState } from "react";
import { useTranslation } from "react-i18next";
import { APP_NETWORK } from "@meridian/shared";
import { api } from "../../lib/api";
import { mapError } from "../../lib/errorMapper";
import { getTransactionExplorerUrl } from "../../lib/explorer";
import { useSignAndSubmit } from "../../hooks/useSignAndSubmit";
import { useWalletStore } from "../../store/wallet";

type Phase = "idle" | "confirm" | "building" | "signing" | "success";

interface MigrationCancelControlsProps {
  vaultId: string;
  onChanged: () => void;
}

// Same in every locale so the confirmation cannot be satisfied by accident or
// lost in translation, as with the pause controls.
const CONFIRM_PHRASE = "CANCEL MIGRATION";

export function MigrationCancelControls({
  vaultId,
  onChanged,
}: MigrationCancelControlsProps) {
  const { t } = useTranslation();
  const { publicKey, connected } = useWalletStore();
  const { signAndSubmit } = useSignAndSubmit();

  const [phase, setPhase] = useState<Phase>("idle");
  const [typed, setTyped] = useState("");
  const [hash, setHash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!connected || !publicKey) return null;

  const busy = phase === "building" || phase === "signing";

  function open() {
    setTyped("");
    setHash(null);
    setError(null);
    setPhase("confirm");
  }

  function close() {
    setTyped("");
    setError(null);
    setPhase("idle");
  }

  async function submit() {
    if (typed.trim() !== CONFIRM_PHRASE || !publicKey) return;
    setError(null);
    try {
      setPhase("building");
      const { xdr } = await api.buildCancelMigration({
        walletAddress: publicKey,
        vaultId,
      });
      setPhase("signing");
      const txHash = await signAndSubmit(xdr);
      setHash(txHash);
      setPhase("success");
      onChanged();
    } catch (err) {
      setError(mapError(err, t, "admin.governance.cancelFailed").message);
      setPhase("confirm");
    }
  }

  if (phase === "idle") {
    return (
      <button
        type="button"
        onClick={open}
        data-testid="migration-cancel-open"
        className="mt-4 rounded-lg border border-red-800/70 bg-red-950/30 px-3 py-1.5 text-xs font-semibold text-red-400 transition-colors duration-150 hover:bg-red-900/40 focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:outline-none"
      >
        {t("admin.governance.cancel")}
      </button>
    );
  }

  return (
    <div
      className="mt-4 space-y-3 rounded-xl border border-gray-800 bg-gray-900/50 p-4"
      data-testid="migration-cancel-confirm"
    >
      {phase === "success" && hash ? (
        <div className="space-y-2" data-testid="migration-cancel-success">
          <p className="text-xs text-emerald-400">
            {t("admin.governance.cancelSuccess")}
          </p>
          <a
            href={getTransactionExplorerUrl(APP_NETWORK.network, hash)}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="migration-cancel-explorer-link"
            className="block text-xs text-blue-400 hover:text-blue-300"
          >
            {t("admin.governance.viewTx")}
          </a>
          <button
            type="button"
            onClick={close}
            className="rounded-lg border border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-300 hover:bg-gray-800"
          >
            {t("admin.governance.close")}
          </button>
        </div>
      ) : (
        <>
          <p className="text-xs font-medium text-gray-300">
            {t("admin.governance.confirmCancelPrompt")}
          </p>
          <label className="block space-y-1.5">
            <span className="text-xs text-gray-500">
              {t("admin.governance.typeToConfirm", { text: CONFIRM_PHRASE })}
            </span>
            <input
              type="text"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={CONFIRM_PHRASE}
              disabled={busy}
              autoComplete="off"
              data-testid="migration-cancel-input"
              className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-paper focus:border-gray-500 focus:outline-none"
            />
          </label>
          {busy && (
            <p
              className="animate-pulse text-xs text-amber-400"
              role="status"
              data-testid="migration-cancel-status"
            >
              {t(
                phase === "building"
                  ? "admin.governance.buildingTx"
                  : "admin.governance.signingTx"
              )}
            </p>
          )}
          {error && (
            <p
              className="text-xs text-red-400"
              role="alert"
              data-testid="migration-cancel-error"
            >
              {error}
            </p>
          )}
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={close}
              disabled={busy}
              className="rounded-lg border border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-300 hover:bg-gray-800 disabled:opacity-50"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              onClick={() => void submit()}
              disabled={busy || typed.trim() !== CONFIRM_PHRASE}
              data-testid="migration-cancel-submit"
              className="rounded-lg bg-paper px-3 py-1.5 text-xs font-semibold text-deep hover:bg-gray-200 disabled:cursor-not-allowed disabled:bg-gray-800 disabled:text-gray-500"
            >
              {t("admin.governance.cancel")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
