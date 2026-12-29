import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AmountInput } from "../ui/AmountInput";
import type { ApiPosition, ApiVault } from "../../lib/api";
import { formatUsd, parseMoneyInput } from "../../lib/format";
import {
  ReadinessChecklist,
  type DepositReadinessProps,
} from "./ReadinessChecklist";
import { getBlockingReadinessItems } from "../../hooks/useDepositReadiness";

type DepositAmountError =
  "required" | "invalid" | "nonPositive" | "exceedsBalance";

// Returns null when the amount is submittable. `availableBalance` is optional:
// the balance check only runs when the caller knows the spendable balance.
function validateDepositAmount(
  amount: string,
  availableBalance: number | undefined,
  locale: string
): DepositAmountError | null {
  if (amount.trim() === "") return "required";
  if (amount.trim().startsWith("-")) return "nonPositive";
  const canonical = parseMoneyInput(amount, locale);
  if (canonical === null || canonical === "") return "invalid";
  const value = Number(canonical);
  if (!Number.isFinite(value)) return "invalid";
  if (value <= 0) return "nonPositive";
  if (availableBalance !== undefined && value > availableBalance) {
    return "exceedsBalance";
  }
  return null;
}

interface DepositTabProps {
  amount: string;
  onAmountChange: (value: string) => void;
  onAmountKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  bestVault: ApiVault | undefined;
  position?: ApiPosition | undefined;
  hasPosition?: boolean;
  isDepositing: boolean;
  isNetworkBlocked?: boolean;
  // True only while the wallet signature is pending; gates the cancel control.
  isSigning?: boolean;
  onCancel?: () => void;
  onSubmit: () => void;
  availableBalance?: number;
  isBalanceError?: boolean;
  onRetryBalance?: () => void;
  readiness?: DepositReadinessProps;
}

export function DepositTab({
  amount,
  onAmountChange,
  onAmountKeyDown,
  bestVault,
  isDepositing,
  isNetworkBlocked = false,
  isSigning,
  onCancel,
  onSubmit,
  availableBalance,
  isBalanceError,
  onRetryBalance,
  readiness,
}: DepositTabProps) {
  const { t, i18n } = useTranslation();
  // True only when the user emptied the field themselves. A completed deposit
  // also clears it, and that must not surface the required message.
  const [clearedByUser, setClearedByUser] = useState(false);
  const error = validateDepositAmount(amount, availableBalance, i18n.language);
  const showError = error !== null && (amount !== "" || clearedByUser);
  const blockingItems = readiness
    ? getBlockingReadinessItems(
        readiness.status,
        readiness.data,
        readiness.riskDisclosureAccepted
      )
    : [];
  // Submitting opens the risk disclosure, so it alone must not disable it.
  const isReadinessBlocked = blockingItems.some(
    (key) => key !== "riskDisclosure"
  );

  function handleMax() {
    if (availableBalance === undefined) return;
    const maxAmount = Number.isInteger(availableBalance)
      ? availableBalance.toString()
      : parseFloat(availableBalance.toFixed(7)).toString();
    setClearedByUser(false);
    onAmountChange(maxAmount);
  }

  return (
    <div className="space-y-4">
      {readiness && <ReadinessChecklist {...readiness} />}
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <span className="text-xs font-medium text-gray-400">
            {t("vaultPanel.amount")}
          </span>
          {isBalanceError ? (
            <div
              data-testid="vault-balance-error"
              className="flex items-center gap-1.5 text-xs text-amber-400"
            >
              <span>{t("vaultPanel.balanceError")}</span>
              {onRetryBalance && (
                <button
                  type="button"
                  data-testid="vault-balance-retry"
                  onClick={onRetryBalance}
                  aria-label={t("vaultPanel.retryBalance")}
                  className="inline-flex min-h-11 items-center text-amber-300 hover:text-amber-200 underline font-medium"
                >
                  {t("common.retry")}
                </button>
              )}
            </div>
          ) : availableBalance !== undefined ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-gray-400">
                {t("vaultPanel.balance")}:{" "}
                {formatUsd(availableBalance, i18n.language)}
              </span>
              <button
                type="button"
                data-testid="vault-deposit-max"
                onClick={handleMax}
                className="inline-flex min-h-11 min-w-11 items-center justify-center px-2 text-xs text-emerald-500 hover:text-emerald-400 transition-colors duration-150"
              >
                {t("vaultPanel.max")}
              </button>
            </div>
          ) : null}
        </div>
        <AmountInput
          currency="USDC"
          value={amount}
          onChange={(v) => {
            setClearedByUser(v === "");
            onAmountChange(v);
          }}
          onKeyDown={onAmountKeyDown}
          invalid={showError}
          describedBy={showError ? "deposit-amount-error" : undefined}
        />
        {showError && (
          <p
            id="deposit-amount-error"
            data-testid="deposit-amount-error"
            role="alert"
            className="mt-2 text-xs text-red-400"
          >
            {t(`vaultPanel.validation.${error}`)}
          </p>
        )}
      </div>
      {blockingItems.length > 0 && (
        <p
          data-testid="deposit-blocked-reason"
          role="status"
          className="text-xs text-amber-300"
        >
          {t("readiness.blockedBy", {
            items: blockingItems
              .map((key) => t(`readiness.items.${key}`))
              .join(", "),
          })}
        </p>
      )}
      <button
        data-testid="vault-deposit-submit"
        onClick={onSubmit}
        disabled={
          error !== null ||
          !bestVault ||
          isDepositing ||
          isNetworkBlocked ||
          isReadinessBlocked
        }
        className="w-full rounded-full bg-settled hover:bg-emerald-400 disabled:bg-gray-800 disabled:text-gray-500 text-night text-base font-semibold min-h-14 transition-colors duration-150 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-paper focus-visible:outline-none"
      >
        {isDepositing ? t("vaultPanel.waiting") : t("vaultPanel.deposit")}
      </button>
      {isSigning && onCancel && (
        <button
          type="button"
          data-testid="vault-deposit-cancel"
          onClick={onCancel}
          className="w-full rounded-full border border-gray-600/70 bg-paper/[0.07] text-paper hover:bg-paper/10 text-sm font-medium min-h-11 py-2.5 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
        >
          {t("common.cancel")}
        </button>
      )}
    </div>
  );
}
