import { useTranslation } from "react-i18next";
import { AmountInput } from "../ui/AmountInput";
import type { ApiPosition, ApiVault } from "../../lib/api";
import {
  formatMoneyInput,
  formatNumber,
  moneyToStroops,
  parseMoneyInput,
} from "../../lib/format";
import { useWalletStore } from "../../store/wallet";
import { useTransactionQuote } from "../../hooks/useTransactionQuote";

/** What the amount box means: USDC to receive, or mUSDC shares to burn. */
export type WithdrawMode = "usdc" | "shares";

interface WithdrawTabProps {
  amount: string;
  // Defaults to receiving an exact USDC amount.
  mode?: WithdrawMode;
  onModeChange?: (mode: WithdrawMode) => void;
  onAmountChange: (value: string) => void;
  onAmountKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  // The vault this position belongs to. Undefined when the vault list does
  // not include it, in which case the withdraw is disabled.
  vault: ApiVault | undefined;
  // Distinguishes the controls when several positions render at once.
  idSuffix?: string;
  position: ApiPosition | undefined;
  hasPosition: boolean;
  isWithdrawing: boolean;
  isNetworkBlocked?: boolean;
  // True only while the wallet signature is pending; gates the cancel control.
  isSigning?: boolean;
  onCancel?: () => void;
  onSubmit: () => void;
}

export function WithdrawTab({
  amount,
  mode = "usdc",
  onModeChange,
  onAmountChange,
  onAmountKeyDown,
  vault,
  idSuffix,
  position,
  hasPosition,
  isWithdrawing,
  isNetworkBlocked = false,
  isSigning,
  onCancel,
  onSubmit,
}: WithdrawTabProps) {
  const { t, i18n } = useTranslation();
  const isUsdcMode = mode === "usdc";
  // The most the box accepts: the position's USDC value, or its share count.
  const limit = isUsdcMode
    ? (position?.deposited ?? 0)
    : (position?.shares ?? 0);
  const canonicalAmount = parseMoneyInput(amount, i18n.language);
  const amountStroops =
    canonicalAmount !== null && canonicalAmount !== ""
      ? moneyToStroops(canonicalAmount)
      : null;
  const limitStroops = moneyToStroops(limit.toFixed(7));
  const amountError =
    amount === ""
      ? null
      : amountStroops === null
        ? "invalid"
        : amountStroops <= 0n
          ? "nonPositive"
          : amountStroops > limitStroops
            ? "exceedsPosition"
            : null;
  const showError = amountError !== null;
  const suffix = idSuffix ? `-${idSuffix}` : "";
  const errorId = `withdraw-amount-error${suffix}`;
  const modes: WithdrawMode[] = ["usdc", "shares"];
  const publicKey = useWalletStore((state) => state.publicKey);
  const isFullUsdcExit =
    isUsdcMode &&
    position !== undefined &&
    canonicalAmount !== null &&
    canonicalAmount !== "" &&
    moneyToStroops(canonicalAmount) >=
      moneyToStroops(position.deposited.toFixed(7));
  const quoteRequest =
    vault &&
    position &&
    publicKey &&
    canonicalAmount !== null &&
    canonicalAmount !== "" &&
    !amountError
      ? {
          action:
            isUsdcMode && !isFullUsdcExit ? ("withdraw_assets" as const) : ("withdraw" as const),
          walletAddress: publicKey,
          vaultId: vault.id,
          ...(isUsdcMode && !isFullUsdcExit
            ? { assets: canonicalAmount }
            : {
                shares: isFullUsdcExit
                  ? position.shares.toFixed(7)
                  : canonicalAmount,
              }),
        }
      : null;
  const quoteQuery = useTransactionQuote(quoteRequest);
  const quoteLiquidity = quoteQuery.data?.availableLiquidity;
  const liquidityExceeded =
    quoteQuery.data !== undefined &&
    quoteLiquidity !== null &&
    quoteLiquidity !== undefined &&
    (quoteQuery.data.isLiquidityExceeded ||
      (quoteQuery.data.grossAssets !== null &&
        moneyToStroops(quoteQuery.data.grossAssets) >
          moneyToStroops(quoteLiquidity)));
  const liquidityMessage =
    liquidityExceeded && quoteLiquidity !== null && quoteLiquidity !== undefined
      ? t("vaultActions.onlyWithdrawable", { amount: quoteLiquidity })
      : null;

  return (
    <div className="space-y-4">
      {!hasPosition ? (
        <p className="text-sm text-gray-400 py-2">{t("vaultPanel.position")}</p>
      ) : (
        <>
          <div
            role="group"
            aria-label={t("vaultPanel.withdrawMode.label")}
            className="grid grid-cols-2 gap-1 rounded-full border border-gray-700 bg-night/60 p-1"
          >
            {modes.map((option) => (
              <button
                key={option}
                type="button"
                data-testid={`vault-withdraw-mode-${option}${suffix}`}
                aria-pressed={mode === option}
                onClick={() => {
                  if (mode !== option) onModeChange?.(option);
                }}
                className={`min-h-11 rounded-full px-3 text-xs font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none ${
                  mode === option
                    ? "bg-settled text-night"
                    : "text-gray-400 hover:text-paper"
                }`}
              >
                {t(`vaultPanel.withdrawMode.${option}`)}
              </button>
            ))}
          </div>
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <span className="text-xs font-medium text-gray-400">
                {t("vaultPanel.amount")}
              </span>
              <button
                data-testid={`vault-withdraw-max${suffix}`}
                onClick={() =>
                  onAmountChange(
                    formatMoneyInput(limit.toFixed(7), i18n.language)
                  )
                }
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded px-2 text-xs text-settled hover:text-emerald-400 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none"
              >
                {t("vaultPanel.max")}:{" "}
                {formatNumber(limit, i18n.language, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </button>
            </div>
            <AmountInput
              currency={isUsdcMode ? "USDC" : "mUSDC"}
              value={amount}
              onChange={onAmountChange}
              onKeyDown={onAmountKeyDown}
              invalid={showError}
              describedBy={showError ? errorId : undefined}
            />
            {showError && (
              <p
                id={errorId}
                data-testid={errorId}
                role="alert"
                className="mt-2 text-xs text-red-400"
              >
                {t(`vaultPanel.validation.${amountError}`)}
              </p>
            )}
            {liquidityMessage ? (
              <p
                role="alert"
                data-testid={`withdraw-liquidity-error${suffix}`}
                className="mt-2 text-xs text-amber-300"
              >
                {liquidityMessage}
              </p>
            ) : null}
          </div>
          <button
            data-testid={`vault-withdraw-submit${suffix}`}
            onClick={onSubmit}
            disabled={
              !amount ||
              !vault ||
              isWithdrawing ||
              amountError !== null ||
              isNetworkBlocked ||
              liquidityExceeded ||
              (quoteRequest !== null && quoteQuery.isFetching)
            }
            className="w-full rounded-full bg-settled hover:bg-emerald-400 disabled:bg-gray-800 disabled:text-gray-500 text-night text-base font-semibold min-h-14 transition-colors duration-150 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-paper focus-visible:outline-none"
          >
            {isWithdrawing ? t("vaultPanel.waiting") : t("vaultPanel.withdraw")}
          </button>
          {isSigning && onCancel && (
            <button
              type="button"
              data-testid={`vault-withdraw-cancel${suffix}`}
              onClick={onCancel}
              className="w-full rounded-full border border-gray-600/70 bg-paper/[0.07] text-paper hover:bg-paper/10 text-sm font-medium min-h-11 py-2.5 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
            >
              {t("common.cancel")}
            </button>
          )}
        </>
      )}
    </div>
  );
}
