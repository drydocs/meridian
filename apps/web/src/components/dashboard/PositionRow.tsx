import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiPosition, ApiVault } from "../../lib/api";
import { formatUsd, formatApy, parseMoneyInput } from "../../lib/format";
import { PROTOCOL_LABEL } from "../../lib/protocolLabels";

interface PositionRowProps {
  position: ApiPosition;
  vault: ApiVault | undefined;
  isWithdrawing: boolean;
  isSigning: boolean;
  onWithdraw: (
    amount: string,
    vaultId: string,
    asset: string
  ) => Promise<boolean>;
  onCancel: () => void;
}

export function PositionRow({
  position,
  vault,
  isWithdrawing,
  isSigning,
  onWithdraw,
  onCancel,
}: PositionRowProps) {
  const { t, i18n } = useTranslation();
  const [withdrawAmount, setWithdrawAmount] = useState("");
  const [isExpanded, setIsExpanded] = useState(false);

  if (!vault) {
    return null;
  }

  function onAmountKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const allowed = [
      "Backspace",
      "Delete",
      "Tab",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
      ".",
      ",",
      " ",
    ];
    if (allowed.includes(e.key) || (e.key >= "0" && e.key <= "9")) return;
    e.preventDefault();
  }

  async function handleWithdraw() {
    if (!withdrawAmount || !vault || !position) return;
    const canonicalAmount = parseMoneyInput(withdrawAmount, i18n.language);
    if (
      canonicalAmount === null ||
      canonicalAmount === "" ||
      Number(canonicalAmount) > position.shares
    ) {
      return;
    }
    const ok = await onWithdraw(canonicalAmount, vault.id, vault.asset);
    if (ok) {
      setWithdrawAmount("");
      setIsExpanded(false);
    }
  }

  return (
    <div className="border-b border-gray-800/50 last:border-b-0">
      <button
        onClick={() => setIsExpanded(!isExpanded)}
        className="w-full px-7 py-4 flex items-center justify-between hover:bg-gray-900/30 transition-colors duration-150 text-left"
      >
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <p className="text-sm font-semibold text-paper truncate">
              {PROTOCOL_LABEL[vault.protocol] ?? vault.protocol}
            </p>
            <span className="text-xs text-emerald-400 font-medium">
              {formatApy(vault.apy, i18n.language)}% APY
            </span>
          </div>
          <div className="flex items-center gap-4 text-xs text-gray-400">
            <span>
              {t("vaultPanel.yourPosition")}:{" "}
              {formatUsd(position.deposited, i18n.language)}
            </span>
            <span className="text-emerald-400">
              +{formatUsd(position.earned, i18n.language)}{" "}
              {t("vaultPanel.earned")}
            </span>
          </div>
        </div>
        <svg
          className={`w-5 h-5 text-gray-400 transition-transform duration-200 ${
            isExpanded ? "rotate-180" : ""
          }`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M19 9l-7 7-7-7"
          />
        </svg>
      </button>

      {isExpanded && (
        <div className="px-7 pb-5">
          <div className="space-y-3">
            <div>
              <label
                htmlFor={`withdraw-${vault.id}`}
                className="block text-sm font-medium text-gray-300 mb-2"
              >
                {t("vaultPanel.withdrawShares")}
              </label>
              <input
                id={`withdraw-${vault.id}`}
                type="text"
                inputMode="decimal"
                value={withdrawAmount}
                onChange={(e) => setWithdrawAmount(e.target.value)}
                onKeyDown={onAmountKeyDown}
                placeholder="0.00"
                disabled={isWithdrawing || isSigning}
                className="w-full rounded-lg border border-gray-700 bg-gray-900 px-4 py-2.5 text-paper placeholder:text-gray-600 focus:border-settled focus:outline-none focus:ring-2 focus:ring-settled/50 disabled:bg-gray-800 disabled:text-gray-500 disabled:cursor-not-allowed transition-colors duration-150"
              />
              <p className="mt-1.5 text-xs text-gray-500">
                {t("vaultPanel.availableShares")}:{" "}
                {position.shares.toFixed(7)}
              </p>
            </div>

            <div className="flex gap-2">
              <button
                onClick={handleWithdraw}
                disabled={
                  !withdrawAmount ||
                  isWithdrawing ||
                  isSigning ||
                  Number(parseMoneyInput(withdrawAmount, i18n.language)) >
                    position.shares
                }
                className="flex-1 rounded-lg bg-amber-700 hover:bg-amber-600 disabled:bg-gray-800 disabled:text-gray-500 text-white text-sm font-semibold py-2.5 transition-all duration-150 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:outline-none"
              >
                {isWithdrawing || isSigning
                  ? t("vaultPanel.withdrawing")
                  : t("vaultPanel.withdraw")}
              </button>
              {(isWithdrawing || isSigning) && (
                <button
                  onClick={onCancel}
                  className="px-4 rounded-lg border border-gray-700 text-gray-400 hover:border-gray-600 hover:text-paper text-sm font-medium transition-colors duration-150"
                >
                  {t("common.cancel")}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
