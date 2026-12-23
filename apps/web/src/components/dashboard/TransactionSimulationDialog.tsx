import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useTransactionQuote } from "../../hooks/useTransactionQuote";
import { useTransactionReviewStore } from "../../store/transactionReview";
import { getWalletConnectSessionTopic } from "../../lib/wallet";
import { Notice } from "../ui/Notice";

const STROOPS_PER_UNIT = 10_000_000;

function formatStroops(value: string, locale: string): string {
  const amount = Number(value) / STROOPS_PER_UNIT;
  return Number.isFinite(amount)
    ? amount.toLocaleString(locale === "fr" ? "fr-FR" : "en-US", {
        maximumFractionDigits: 7,
      })
    : value;
}

/**
 * Shows the simulated result of a deposit or withdrawal before the wallet is
 * asked to sign it. Mounted once by the vault panel; it renders only while a
 * review is open in `useTransactionReviewStore`.
 */
interface TransactionSimulationDialogProps {
  awaitingMobileWallet?: boolean;
}

export function TransactionSimulationDialog({
  awaitingMobileWallet = false,
}: TransactionSimulationDialogProps = {}) {
  const { t, i18n } = useTranslation();
  const {
    request,
    status,
    built,
    quote,
    blockedReason,
    error,
    retry,
    setSlippageBps,
    confirm,
    cancel,
  } = useTransactionReviewStore();
  const quoteRequest = request
    ? { ...request.quoteRequest, slippageBps: request.slippageBps }
    : null;
  const quoteQuery = useTransactionQuote(quoteRequest);

  useEffect(() => {
    if (!request) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [request, cancel]);

  if (!request) return null;

  const isDeposit = request.operation === "deposit";
  const isExactUsdc = request.operation === "withdraw_assets";
  const resultUnit = isDeposit ? "mUSDC" : request.asset;
  const isTouchDevice =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;
  const row = (label: string, value: string) => (
    <div className="flex justify-between gap-4">
      <dt className="text-gray-400">{label}</dt>
      <dd className="text-right text-paper">{value}</dd>
    </div>
  );

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      data-testid="transaction-simulation-backdrop"
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="transaction-simulation-title"
        data-testid="transaction-simulation-dialog"
        className="w-full max-w-md rounded-2xl border border-gray-700 bg-deep p-6"
      >
        <h2
          id="transaction-simulation-title"
          className="text-lg font-semibold text-paper"
        >
          {t("vaultPanel.simulation.title")}
        </h2>

        {status === "preparing" ? (
          <p role="status" className="mt-4 text-sm text-gray-400">
            {t("vaultPanel.simulation.loading")}
          </p>
        ) : null}

        {status === "failed" ? (
          <div className="mt-4 space-y-3">
            <p role="alert" className="text-sm text-red-400">
              {t("vaultPanel.simulation.failed")}
            </p>
            {error ? <p className="text-sm text-gray-400">{error}</p> : null}
          </div>
        ) : null}

        {status === "blocked" && blockedReason ? (
          <p role="alert" className="mt-4 text-sm text-amber-300">
            {blockedReason}
          </p>
        ) : null}

        {status === "failed" && displayedQuote ? (
          <dl className="mt-5 space-y-3 text-sm">
            {displayedQuote.grossAssets !== null
              ? row(
                  t("vaultPanel.simulation.gross"),
                  `${displayedQuote.grossAssets} USDC`
                )
              : null}
            {displayedQuote.performanceFee !== null
              ? row(
                  t("vaultPanel.simulation.performanceFee"),
                  `${displayedQuote.performanceFee} USDC`
                )
              : null}
            {row(
              t("vaultPanel.simulation.net"),
              `${isDeposit ? displayedQuote.expectedShares ?? "-" : displayedQuote.expectedAssets ?? "-"} ${resultUnit}`
            )}
            {isDeposit
              ? row(
                  t("vaultPanel.simulation.depositCapHeadroom"),
                  displayedQuote.depositCapHeadroom === null
                    ? t("vaultPanel.simulation.uncapped")
                    : `${displayedQuote.depositCapHeadroom} USDC`
                )
              : row(
                  t("vaultPanel.simulation.availableLiquidity"),
                  `${displayedQuote.availableLiquidity ?? "-"} USDC`
                )}
            {row(
              t("vaultPanel.simulation.minimumReceived"),
              `${displayedQuote.recommendedMinimum} ${resultUnit}`
            )}
          </dl>
        ) : null}

        {status === "ready" && built ? (
          <dl className="mt-5 space-y-3 text-sm">
            {row(
              t("vaultPanel.simulation.operation"),
              t(
                isDeposit
                  ? "vaultPanel.simulation.deposit"
                  : "vaultPanel.simulation.withdraw"
              )
            )}
            {row(
              t("vaultPanel.simulation.amount"),
              `${request.amount} ${isDeposit || isExactUsdc ? request.asset : "mUSDC"}`
            )}
            {row(
              t(
                isDeposit
                  ? "vaultPanel.simulation.expectedShares"
                  : "vaultPanel.simulation.net"
              ),
              `${formatStroops(built.simulationResult, i18n.language)} ${resultUnit}`
            )}
            {displayedQuote && displayedQuote.grossAssets !== null
              ? row(
                  t("vaultPanel.simulation.gross"),
                  `${displayedQuote.grossAssets} USDC`
                )
              : null}
            {displayedQuote && displayedQuote.performanceFee !== null
              ? row(
                  t("vaultPanel.simulation.performanceFee"),
                  `${displayedQuote.performanceFee} USDC`
                )
              : null}
            {!isDeposit && displayedQuote
              ? row(
                  t("vaultPanel.simulation.availableLiquidity"),
                  `${displayedQuote.availableLiquidity ?? "-"} USDC`
                )
              : null}
            {!isDeposit && displayedQuote
              ? row(
                  t("vaultPanel.simulation.maximumWithdrawable"),
                  `${displayedQuote.maxWithdrawable ?? "-"} USDC`
                )
              : null}
            {row(
              t("vaultPanel.simulation.fee"),
              `${formatStroops(built.fee, i18n.language)} XLM`
            )}
            {displayedQuote?.depositCapHeadroom !== undefined
              ? row(
                  t("vaultPanel.simulation.depositCapHeadroom"),
                  displayedQuote.depositCapHeadroom === null
                    ? t("vaultPanel.simulation.uncapped")
                    : `${displayedQuote.depositCapHeadroom} USDC`
                )
              : null}
            {isExactUsdc
              ? row(
                  t("vaultPanel.simulation.sharesToBurn"),
                  built.sharesToBurn === undefined
                    ? "-"
                    : `${built.sharesToBurn} mUSDC`
                )
              : null}
            {isExactUsdc
              ? row(
                  t("vaultPanel.simulation.maximumShares"),
                  built.maxSharesIn === undefined
                    ? "-"
                    : `${built.maxSharesIn} mUSDC`
                )
              : null}
            {displayedQuote
              ? row(
                  t("vaultPanel.simulation.minimumReceived"),
                  `${displayedQuote.recommendedMinimum} ${resultUnit}`
                )
              : null}
          </dl>
        ) : null}

        {status === "blocked" && displayedQuote ? (
          <dl className="mt-5 space-y-3 text-sm">
            {displayedQuote.grossAssets !== null
              ? row(
                  t("vaultPanel.simulation.gross"),
                  `${displayedQuote.grossAssets} USDC`
                )
              : null}
            {displayedQuote.performanceFee !== null
              ? row(
                  t("vaultPanel.simulation.performanceFee"),
                  `${displayedQuote.performanceFee} USDC`
                )
              : null}
            {displayedQuote.expectedAssets !== undefined
              ? row(
                  t("vaultPanel.simulation.net"),
                  `${displayedQuote.expectedAssets} USDC`
                )
              : null}
            {!displayedQuote.isLiquidityExceeded
              ? row(
                  t("vaultPanel.simulation.minimumReceived"),
                  `${displayedQuote.recommendedMinimum} USDC`
                )
              : null}
            {displayedQuote.isLiquidityExceeded
              ? row(
                  t("vaultPanel.simulation.amount"),
                  `${request.amount} ${request.asset}`
                )
              : null}
            {row(
              t("vaultPanel.simulation.availableLiquidity"),
              `${displayedQuote.availableLiquidity ?? "-"} USDC`
            )}
            {row(
              t("vaultPanel.simulation.maximumWithdrawable"),
              `${displayedQuote.maxWithdrawable ?? "-"} USDC`
            )}
          </dl>
        ) : null}

        {awaitingMobileWallet
          ? (() => {
              const walletConnectTopic = isTouchDevice
                ? getWalletConnectSessionTopic()
                : null;
              return (
                <Notice
                  tone="info"
                  glyph="partial"
                  role="status"
                  testId="mobile-wallet-notice"
                  className="mt-4"
                  actionLabel={
                    walletConnectTopic
                      ? t("walletConnect.openWalletApp")
                      : undefined
                  }
                  onAction={
                    walletConnectTopic
                      ? () => {
                          window.location.href = `wc:${walletConnectTopic}@2`;
                        }
                      : undefined
                  }
                >
                  {t("walletConnect.confirmInWalletApp")}
                </Notice>
              );
            })()
          : null}

        <div className="mt-6 flex justify-end gap-3">
          <button
            type="button"
            data-testid="simulation-cancel"
            onClick={cancel}
            className="rounded-lg border border-gray-700 px-4 py-2 text-sm text-gray-300 hover:bg-gray-800"
          >
            {t("vaultPanel.simulation.cancel")}
          </button>
          {status === "failed" ? (
            <button
              type="button"
              data-testid="simulation-retry"
              onClick={retry}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
            >
              {t("common.retry")}
            </button>
          ) : null}
          {status === "ready" && built ? (
            <button
              type="button"
              data-testid="simulation-confirm"
              onClick={confirm}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
            >
              {t("vaultPanel.simulation.confirm")}
            </button>
          ) : null}
        </div>
      </section>
    </div>,
    document.body
  );
}
