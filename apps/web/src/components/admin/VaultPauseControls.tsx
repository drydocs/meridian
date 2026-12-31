import { useState } from "react";
import { useTranslation } from "react-i18next";
import { APP_NETWORK } from "@meridian/shared";
import { api } from "../../lib/api";
import { mapError } from "../../lib/errorMapper";
import { getTransactionExplorerUrl } from "../../lib/explorer";
import { useSignAndSubmit } from "../../hooks/useSignAndSubmit";
import { useWalletStore } from "../../store/wallet";

type Phase = "idle" | "confirm" | "building" | "signing" | "success";

interface VaultPauseControlsProps {
  vaultId: string;
  vaultAsset: string;
  vaultContractId: string;
  paused: boolean;
  onChanged: () => void;
}

// The phrase is the same in every locale so the confirmation cannot be
// satisfied by accident or lost in translation.
const CONFIRM_PHRASE = { pause: "PAUSE", unpause: "UNPAUSE" } as const;

function shortenContractId(contractId: string): string {
  if (contractId.length <= 12) return contractId;
  return `${contractId.slice(0, 6)}...${contractId.slice(-6)}`;
}

export function VaultPauseControls({
  vaultId,
  vaultAsset,
  vaultContractId,
  paused,
  onChanged,
}: VaultPauseControlsProps) {
  const { t } = useTranslation();
  const { publicKey, connected } = useWalletStore();
  const { signAndSubmit } = useSignAndSubmit();

  const [phase, setPhase] = useState<Phase>("idle");
  const [typed, setTyped] = useState("");
  const [hash, setHash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The action is fixed when the confirmation opens, because the vault state
  // refetch after a success flips `paused` while the result is still showing.
  const [targetPaused, setTargetPaused] = useState(!paused);

  if (!connected || !publicKey) return null;

  const phrase = targetPaused ? CONFIRM_PHRASE.pause : CONFIRM_PHRASE.unpause;
  const busy = phase === "building" || phase === "signing";
  const shortContractId = shortenContractId(vaultContractId);

  function open() {
    setTargetPaused(!paused);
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
    if (typed.trim() !== phrase || !publicKey) return;
    setError(null);
    try {
      setPhase("building");
      const { xdr } = await api.buildSetPaused({
        walletAddress: publicKey,
        vaultId,
        paused: targetPaused,
      });
      setPhase("signing");
      const txHash = await signAndSubmit(xdr);
      setHash(txHash);
      setPhase("success");
      onChanged();
    } catch (err) {
      setError(mapError(err, t, "admin.vaultState.pauseFailed").message);
      setPhase("confirm");
    }
  }

  if (phase === "idle") {
    return (
      <button
        type="button"
        onClick={open}
        data-testid="vault-pause-open"
        className={`mt-5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none ${
          paused
            ? "border-emerald-800/70 bg-emerald-950/30 text-emerald-400 hover:bg-emerald-900/40 focus-visible:ring-emerald-500"
            : "border-amber-800/70 bg-amber-950/30 text-amber-400 hover:bg-amber-900/40 focus-visible:ring-amber-500"
        }`}
      >
        {t(paused ? "admin.vaultState.unpause" : "admin.vaultState.pause")}
      </button>
    );
  }

  return (
    <div
      className="mt-5 space-y-3 rounded-xl border border-gray-800 bg-gray-900/50 p-4"
      data-testid="vault-pause-confirm"
    >
      {phase === "success" && hash ? (
        <div className="space-y-2" data-testid="vault-pause-success">
          <p className="text-xs text-emerald-400">
            {t("admin.vaultState.success")}
          </p>
          <a
            href={getTransactionExplorerUrl(APP_NETWORK.network, hash)}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="vault-pause-explorer-link"
            className="block text-xs text-blue-400 hover:text-blue-300"
          >
            {t("admin.vaultState.viewTx")}
          </a>
          <button
            type="button"
            onClick={close}
            className="rounded-lg border border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-300 hover:bg-gray-800"
          >
            {t("admin.vaultState.close")}
          </button>
        </div>
      ) : (
        <>
          <div className="text-xs text-gray-400 mb-2">
            <p className="font-medium text-gray-300">
              {t("admin.vaultState.asset")}: {vaultAsset}
            </p>
            <p className="font-mono">
              {t("admin.vaultState.contractId")}: {shortContractId}
            </p>
          </div>
          <p className="text-xs font-medium text-gray-300">
            {t(
              targetPaused
                ? "admin.vaultState.confirmPausePrompt"
                : "admin.vaultState.confirmUnpausePrompt"
            )}
          </p>
          <label className="block space-y-1.5">
            <span className="text-xs text-gray-500">
              {t("admin.vaultState.typeToConfirm", { text: phrase })}
            </span>
            <input
              type="text"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={phrase}
              disabled={busy}
              autoComplete="off"
              data-testid="vault-pause-input"
              className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-paper focus:border-gray-500 focus:outline-none"
            />
          </label>
          {busy && (
            <p
              className="animate-pulse text-xs text-amber-400"
              role="status"
              data-testid="vault-pause-status"
            >
              {t(
                phase === "building"
                  ? "admin.vaultState.buildingTx"
                  : "admin.vaultState.signingTx"
              )}
            </p>
          )}
          {error && (
            <p
              className="text-xs text-red-400"
              role="alert"
              data-testid="vault-pause-error"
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
              disabled={busy || typed.trim() !== phrase}
              data-testid="vault-pause-submit"
              className="rounded-lg bg-paper px-3 py-1.5 text-xs font-semibold text-deep hover:bg-gray-200 disabled:cursor-not-allowed disabled:bg-gray-800 disabled:text-gray-500"
            >
              {t(
                targetPaused
                  ? "admin.vaultState.pause"
                  : "admin.vaultState.unpause"
              )}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
