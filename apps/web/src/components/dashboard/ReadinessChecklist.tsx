import { useTranslation } from "react-i18next";
import {
  formatReadinessNumber,
  type DepositReadinessData,
  type ReadinessFetchStatus,
} from "../../hooks/useDepositReadiness";

export type ReadinessRowState = "ready" | "loading" | "unknown" | "blocked";

export interface DepositReadinessProps {
  status: ReadinessFetchStatus;
  data: DepositReadinessData | undefined;
  riskDisclosureAccepted: boolean;
  onRetry: () => void;
  onAddTrustline: () => void;
  isAddingTrustline?: boolean;
  onOpenRiskDisclosure: () => void;
}

function StatusBadge({ state }: { state: ReadinessRowState }) {
  if (state === "ready") {
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-xs font-bold text-emerald-400"
      >
        ✓
      </span>
    );
  }
  if (state === "loading") {
    return (
      <span
        aria-hidden="true"
        className="inline-block h-4 w-4 shrink-0 animate-pulse rounded-full bg-gray-700"
      />
    );
  }
  if (state === "unknown") {
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-xs font-bold text-amber-300"
      >
        ?
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-red-500/15 text-xs font-bold text-red-400"
    >
      !
    </span>
  );
}

export function ReadinessChecklist({
  status,
  data,
  riskDisclosureAccepted,
  onRetry,
  onAddTrustline,
  isAddingTrustline = false,
  onOpenRiskDisclosure,
}: DepositReadinessProps) {
  const { t } = useTranslation();

  const isLoading = status === "loading" || status === "idle";
  const isError = status === "error";

  const usdcState: ReadinessRowState = isLoading
    ? "loading"
    : isError || !data
      ? "unknown"
      : data.usdc.availableBalance > 0
        ? "ready"
        : "blocked";

  const usdcTrustlineState: ReadinessRowState = isLoading
    ? "loading"
    : isError || !data
      ? "unknown"
      : data.usdc.hasTrustline
        ? "ready"
        : "blocked";

  const musdcTrustlineState: ReadinessRowState = isLoading
    ? "loading"
    : isError || !data
      ? "unknown"
      : data.musdc.hasTrustline
        ? "ready"
        : "blocked";

  const xlmState: ReadinessRowState = isLoading
    ? "loading"
    : isError || !data
      ? "unknown"
      : data.xlm.isReady
        ? "ready"
        : "blocked";

  const riskState: ReadinessRowState = riskDisclosureAccepted
    ? "ready"
    : "blocked";

  function renderUsdcDetail() {
    if (isLoading) {
      return (
        <span className="text-gray-400">{t("readiness.checking")}</span>
      );
    }
    if (isError || !data) {
      return (
        <span className="text-amber-300">{t("readiness.unknown")}</span>
      );
    }

    const { heldBalance, sellingLiabilities, availableBalance } = data.usdc;
    if (sellingLiabilities > 0) {
      return (
        <span
          className={
            availableBalance > 0 ? "text-gray-300" : "text-amber-300"
          }
        >
          {t("readiness.usdcOpenOffers", {
            held: formatReadinessNumber(sellingLiabilities),
            available: formatReadinessNumber(availableBalance),
          })}
        </span>
      );
    }

    if (heldBalance === 0) {
      return (
        <span className="text-red-300">{t("readiness.usdcZero")}</span>
      );
    }

    return (
      <span className="text-emerald-400">
        {t("readiness.usdcAvailable", {
          amount: formatReadinessNumber(availableBalance),
        })}
      </span>
    );
  }

  function renderXlmDetail() {
    if (isLoading) {
      return (
        <span className="text-gray-400">{t("readiness.checking")}</span>
      );
    }
    if (isError || !data) {
      return (
        <span className="text-amber-300">{t("readiness.unknown")}</span>
      );
    }
    if (data.xlm.isReady) {
      return (
        <span className="text-emerald-400">{t("readiness.ready")}</span>
      );
    }
    return (
      <span className="text-red-300">
        {t("readiness.xlmNeeded", {
          amount: formatReadinessNumber(data.xlm.needed),
        })}
      </span>
    );
  }

  function renderTrustlineDetail(hasTrustline: boolean) {
    if (isLoading) {
      return (
        <span className="text-gray-400">{t("readiness.checking")}</span>
      );
    }
    if (isError || !data) {
      return (
        <span className="text-amber-300">{t("readiness.unknown")}</span>
      );
    }
    if (hasTrustline) {
      return (
        <span className="text-emerald-400">{t("readiness.ready")}</span>
      );
    }
    return (
      <span className="text-red-300">{t("readiness.trustlineMissing")}</span>
    );
  }

  return (
    <section
      data-testid="readiness-checklist"
      aria-label={t("readiness.title")}
      className="rounded-2xl border border-gray-800 bg-night/50 p-3.5 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
          {t("readiness.title")}
        </h3>
        {isError && (
          <button
            type="button"
            data-testid="readiness-retry"
            onClick={onRetry}
            className="text-xs font-medium text-amber-300 hover:text-amber-200 underline"
          >
            {t("common.retry")}
          </button>
        )}
      </div>

      <ul className="space-y-2 text-xs">
        {/* USDC balance */}
        <li
          data-testid="readiness-item-usdcBalance"
          data-state={usdcState}
          className="flex items-start justify-between gap-2"
        >
          <div className="flex items-start gap-2 min-w-0">
            <StatusBadge state={usdcState} />
            <div className="min-w-0">
              <p className="font-medium text-paper">
                {t("readiness.items.usdcBalance")}
              </p>
              <p className="leading-snug">{renderUsdcDetail()}</p>
            </div>
          </div>
        </li>

        {/* USDC trustline */}
        <li
          data-testid="readiness-item-usdcTrustline"
          data-state={usdcTrustlineState}
          className="flex items-start justify-between gap-2"
        >
          <div className="flex items-start gap-2 min-w-0">
            <StatusBadge state={usdcTrustlineState} />
            <div className="min-w-0">
              <p className="font-medium text-paper">
                {t("readiness.items.usdcTrustline")}
              </p>
              <p className="leading-snug">
                {renderTrustlineDetail(Boolean(data?.usdc.hasTrustline))}
              </p>
            </div>
          </div>
          {usdcTrustlineState === "blocked" && (
            <button
              type="button"
              data-testid="readiness-add-usdc-trustline"
              onClick={onAddTrustline}
              disabled={isAddingTrustline}
              className="shrink-0 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50 transition-colors"
            >
              {isAddingTrustline
                ? t("readiness.addingTrustline")
                : t("readiness.addTrustline")}
            </button>
          )}
        </li>

        {/* mUSDC trustline */}
        <li
          data-testid="readiness-item-musdcTrustline"
          data-state={musdcTrustlineState}
          className="flex items-start justify-between gap-2"
        >
          <div className="flex items-start gap-2 min-w-0">
            <StatusBadge state={musdcTrustlineState} />
            <div className="min-w-0">
              <p className="font-medium text-paper">
                {t("readiness.items.musdcTrustline")}
              </p>
              <p className="leading-snug">
                {renderTrustlineDetail(Boolean(data?.musdc.hasTrustline))}
              </p>
            </div>
          </div>
          {musdcTrustlineState === "blocked" && (
            <button
              type="button"
              data-testid="readiness-add-musdc-trustline"
              onClick={onAddTrustline}
              disabled={isAddingTrustline}
              className="shrink-0 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50 transition-colors"
            >
              {isAddingTrustline
                ? t("readiness.addingTrustline")
                : t("readiness.addTrustline")}
            </button>
          )}
        </li>

        {/* XLM available for fees */}
        <li
          data-testid="readiness-item-xlmFees"
          data-state={xlmState}
          className="flex items-start justify-between gap-2"
        >
          <div className="flex items-start gap-2 min-w-0">
            <StatusBadge state={xlmState} />
            <div className="min-w-0">
              <p className="font-medium text-paper">
                {t("readiness.items.xlmFees")}
              </p>
              <p className="leading-snug">{renderXlmDetail()}</p>
            </div>
          </div>
        </li>

        {/* Risk disclosure */}
        <li
          data-testid="readiness-item-riskDisclosure"
          data-state={riskState}
          className="flex items-start justify-between gap-2"
        >
          <div className="flex items-start gap-2 min-w-0">
            <StatusBadge state={riskState} />
            <div className="min-w-0">
              <p className="font-medium text-paper">
                {t("readiness.items.riskDisclosure")}
              </p>
              <p className="leading-snug">
                {riskDisclosureAccepted ? (
                  <span className="text-emerald-400">
                    {t("readiness.accepted")}
                  </span>
                ) : (
                  <span className="text-red-300">
                    {t("readiness.riskDisclosureRequired")}
                  </span>
                )}
              </p>
            </div>
          </div>
          {!riskDisclosureAccepted && (
            <button
              type="button"
              data-testid="readiness-open-risk-disclosure"
              onClick={onOpenRiskDisclosure}
              className="shrink-0 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-200 hover:bg-amber-500/20 transition-colors"
            >
              {t("readiness.reviewDisclosure")}
            </button>
          )}
        </li>
      </ul>
    </section>
  );
}
