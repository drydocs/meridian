import { useAdminHistory } from "../../hooks/useAdminHistory";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { getTransactionExplorerUrl } from "../../lib/explorer";

const ACTION_BADGE: Record<string, { labelKey: string; className: string }> = {
  set_admin: {
    labelKey: "adminHistory.actions.setAdmin",
    className: "bg-entry/15 text-blue-400 border-entry/30",
  },
  set_paused: {
    labelKey: "adminHistory.actions.paused",
    className: "bg-red-500/15 text-red-400 border-red-500/30",
  },
  set_adapter: {
    labelKey: "adminHistory.actions.adapter",
    className: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  },
  migrate_adapter: {
    labelKey: "adminHistory.actions.migrate",
    className: "bg-purple-500/15 text-purple-400 border-purple-500/30",
  },
  begin_migration: {
    labelKey: "adminHistory.actions.beginMigration",
    className: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  },
  cancel_migration: {
    labelKey: "adminHistory.actions.cancelMigration",
    className: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  },
  rescue_token: {
    labelKey: "adminHistory.actions.rescueToken",
    className: "bg-red-500/15 text-red-400 border-red-500/30",
  },
  set_total_deposit_cap: {
    labelKey: "adminHistory.actions.setDepositCap",
    className: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  },
  transfer_admin: {
    labelKey: "adminHistory.actions.transferAdmin",
    className: "bg-entry/15 text-blue-400 border-entry/30",
  },
  accept_admin: {
    labelKey: "adminHistory.actions.acceptAdmin",
    className: "bg-entry/15 text-blue-400 border-entry/30",
  },
};

function formatTimestamp(iso: string, t: TFunction, locale: string): string {
  const date = new Date(iso);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  if (diffMins < 1) return t("adminHistory.time.justNow");
  if (diffMins < 60)
    return t("adminHistory.time.minutesAgo", { count: diffMins });
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24)
    return t("adminHistory.time.hoursAgo", { count: diffHours });
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return t("adminHistory.time.daysAgo", { count: diffDays });
  return date.toLocaleDateString(locale);
}

interface AdminActionHistoryProps {
  vaultId: string;
  network: "testnet" | "mainnet";
  // "public" reads the route that needs no session (status page).
  source?: "public" | "admin";
}

export function AdminActionHistory({
  vaultId,
  network,
  source = "admin",
}: AdminActionHistoryProps) {
  const { t, i18n } = useTranslation();
  const { data, isLoading, isError } = useAdminHistory(vaultId, source);

  const actions = data?.actions ?? [];

  return (
    <div className="rounded-2xl border border-gray-800 bg-deep overflow-hidden">
      <div className="px-7 pt-7 pb-4">
        <h2 className="text-sm font-semibold text-gray-400 uppercase tracking-wider">
          {t("adminHistory.title", "Admin Action History")}
        </h2>
        <p className="text-xs text-gray-400 mt-1">
          {t(
            "adminHistory.subtitle",
            "Chronological log of vault administration calls"
          )}
        </p>
      </div>

      <div className="px-7 pb-7">
        {isLoading ? (
          <div className="space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div
                key={i}
                className="h-12 bg-gray-800/50 rounded-xl animate-pulse"
              />
            ))}
          </div>
        ) : isError ? (
          <div className="rounded-xl border border-red-900/50 bg-red-950/20 px-4 py-3">
            <p className="text-sm text-red-400">
              {t("adminHistory.error", "Failed to load admin history")}
            </p>
          </div>
        ) : actions.length === 0 ? (
          <div className="rounded-xl border border-gray-800 bg-gray-900/40 px-4 py-8 text-center">
            <p className="text-sm text-gray-400">
              {t("adminHistory.empty", "No admin actions recorded yet")}
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {actions.map((action) => {
              const known = ACTION_BADGE[action.type];
              // Unknown action types show the raw type; it is data from the
              // contract, not UI copy.
              const badge = {
                label: known ? t(known.labelKey) : action.type,
                className:
                  known?.className ??
                  "bg-gray-500/15 text-gray-400 border-gray-500/30",
              };
              const explorerUrl = getTransactionExplorerUrl(
                network,
                action.transactionHash
              );

              return (
                <div
                  key={action.id}
                  className="flex items-center gap-4 rounded-xl border border-gray-800 bg-night px-4 py-3 hover:border-gray-700 transition-colors duration-150"
                >
                  <span
                    className={`shrink-0 rounded-lg border px-2.5 py-1 text-xs font-semibold ${badge.className}`}
                  >
                    {badge.label}
                  </span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-gray-300 truncate">
                      {action.summary}
                    </p>
                    <p className="text-xs text-gray-400 mt-0.5">
                      {action.sourceAccount.slice(0, 8)}...
                      {action.sourceAccount.slice(-4)}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-xs text-gray-400">
                      {formatTimestamp(action.timestamp, t, i18n.language)}
                    </p>
                    <a
                      href={explorerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-blue-400 hover:text-blue-300 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:outline-none rounded"
                    >
                      {t("adminHistory.viewTx", "View tx")}
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
