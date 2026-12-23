/**
 * ServiceStatusPanel — live operational status panel for the public status
 * page (#1651).
 *
 * Shows:
 *  - Overall state: Operational, Degraded, or Outage.
 *  - API readiness row (operational / degraded / unreachable).
 *  - One row per keeper with its last success as relative time.
 *  - Stale accrual warning when now − lastSuccessMs > 2 × intervalMs.
 *  - Paused banner from the existing vault state.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useSystemStatus,
  isAccrualStale,
  type OverallState,
  type ApiReadiness,
} from "../../hooks/useSystemStatus";
import { useVaultState } from "../../hooks/useVaultState";
import { formatDuration } from "../../lib/format";
import type { KeeperHealthEntry } from "../../lib/api";

// Tick interval for the "X minutes ago" relative time strings.
const NOW_TICK_MS = 30_000;

// ---------------------------------------------------------------------------
// Overall badge
// ---------------------------------------------------------------------------

const OVERALL_BADGE: Record<
  OverallState,
  { dot: string; label: string; badge: string }
> = {
  operational: {
    dot: "bg-settled",
    label: "status.service.overall.operational",
    badge: "text-emerald-400 bg-emerald-900/30 border-emerald-800",
  },
  degraded: {
    dot: "bg-amber-400",
    label: "status.service.overall.degraded",
    badge: "text-amber-300 bg-amber-900/30 border-amber-800",
  },
  outage: {
    dot: "bg-red-500",
    label: "status.service.overall.outage",
    badge: "text-red-400 bg-red-900/30 border-red-800",
  },
};

// ---------------------------------------------------------------------------
// API readiness row
// ---------------------------------------------------------------------------

const API_READINESS_STYLE: Record<
  ApiReadiness,
  { dot: string; label: string }
> = {
  operational: { dot: "bg-settled", label: "status.service.api.operational" },
  degraded: { dot: "bg-amber-400", label: "status.service.api.degraded" },
  unreachable: { dot: "bg-red-500", label: "status.service.api.unreachable" },
};

function ApiReadinessRow({ readiness }: { readiness: ApiReadiness }) {
  const { t } = useTranslation();
  const style = API_READINESS_STYLE[readiness];
  return (
    <div
      data-testid="api-readiness-row"
      className="flex items-center justify-between gap-4 py-3"
    >
      <span className="text-sm text-gray-400">
        {t("status.service.api.label")}
      </span>
      <div className="flex items-center gap-2">
        <span
          data-testid="api-readiness-dot"
          className={`h-2.5 w-2.5 rounded-full shrink-0 ${style.dot}`}
        />
        <span className="text-sm text-paper">{t(style.label)}</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Keeper row
// ---------------------------------------------------------------------------

const KEEPER_LABEL_KEY: Record<KeeperHealthEntry["id"], string> = {
  accrual: "admin.keeperHealth.accrual",
  migration: "admin.keeperHealth.migration",
  alert: "admin.keeperHealth.alert",
  snapshot: "admin.keeperHealth.snapshot",
  ttl: "admin.keeperHealth.ttl",
};

function KeeperRow({
  keeper,
  now,
}: {
  keeper: KeeperHealthEntry;
  now: number;
}) {
  const { t } = useTranslation();
  const stale = isAccrualStale(keeper, now);

  return (
    <div
      data-testid={`keeper-row-${keeper.id}`}
      className="flex items-center justify-between gap-4 py-3"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span
          data-testid={`keeper-status-dot-${keeper.id}`}
          className={`h-2.5 w-2.5 rounded-full shrink-0 ${
            keeper.healthy && !stale ? "bg-settled" : "bg-red-500"
          }`}
        />
        <span className="text-sm text-paper truncate">
          {t(KEEPER_LABEL_KEY[keeper.id])}
        </span>
        {stale && (
          <span
            data-testid={`keeper-stale-${keeper.id}`}
            className="shrink-0 rounded-full border border-amber-800 px-2 py-0.5 text-xs font-medium text-amber-300"
          >
            {t("status.service.keeper.stale")}
          </span>
        )}
      </div>
      <div className="text-right shrink-0">
        {keeper.lastSuccessMs === null ? (
          <span className="text-xs text-gray-400">
            {t("admin.keeperHealth.never")}
          </span>
        ) : (
          <span
            data-testid={`keeper-last-run-${keeper.id}`}
            className="text-xs text-gray-400"
          >
            {t("status.service.keeper.lastRun", {
              duration: formatDuration(now - keeper.lastSuccessMs),
            })}
          </span>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ServiceStatusPanel
// ---------------------------------------------------------------------------

export function ServiceStatusPanel() {
  const { t } = useTranslation();
  const { status, overall, isLoading } = useSystemStatus();
  const { data: vaultState } = useVaultState();

  // Date.now() advances on a tick so "X minutes ago" updates without a refetch.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), NOW_TICK_MS);
    return () => clearInterval(id);
  }, []);

  const badge = OVERALL_BADGE[overall];

  return (
    <div
      data-testid="service-status-panel"
      className="rounded-2xl border border-gray-800 bg-deep overflow-hidden"
    >
      {/* Panel header with overall state badge */}
      <div className="px-6 pt-5 pb-4 border-b border-gray-800 flex items-center justify-between gap-3">
        <p className="text-sm font-semibold text-paper">
          {t("status.service.title")}
        </p>
        {!isLoading && (
          <span
            data-testid="overall-state-badge"
            aria-live="polite"
            className={`flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${badge.badge}`}
          >
            <span className={`h-2 w-2 rounded-full ${badge.dot}`} />
            {t(badge.label)}
          </span>
        )}
        {isLoading && (
          <div className="h-5 w-24 bg-gray-800 rounded-full animate-pulse" />
        )}
      </div>

      <div className="px-6 py-5 space-y-1">
        {/* Paused banner */}
        {vaultState?.paused && (
          <div
            data-testid="vault-paused-banner"
            role="alert"
            className="mb-4 rounded-xl border border-amber-800/70 bg-amber-950/20 px-4 py-3"
          >
            <p className="text-sm font-medium text-amber-300">
              {t("status.service.vaultPaused")}
            </p>
          </div>
        )}

        {isLoading ? (
          <div className="space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="flex items-center justify-between py-2">
                <div className="h-4 w-32 bg-gray-800 rounded animate-pulse" />
                <div className="h-4 w-20 bg-gray-800 rounded animate-pulse" />
              </div>
            ))}
          </div>
        ) : (
          <div aria-live="polite" className="divide-y divide-gray-800">
            {/* API readiness */}
            <ApiReadinessRow readiness={status.api} />

            {/* Keeper rows */}
            {status.keepers.map((keeper) => (
              <KeeperRow key={keeper.id} keeper={keeper} now={now} />
            ))}

            {/* Empty keeper list fallback */}
            {status.keepers.length === 0 && (
              <div className="py-3 text-sm text-gray-400">
                {t("status.service.keeper.none")}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
