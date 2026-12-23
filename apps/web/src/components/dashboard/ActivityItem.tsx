import { useTranslation } from "react-i18next";
import { APP_NETWORK } from "@meridian/shared";
import type { ActivityStatus, LocalActivity } from "../../store/activity";
import { getTransactionExplorerUrl } from "../../lib/explorer";

interface ActivityItemProps {
  activity: LocalActivity;
  onRetry?: (activity: LocalActivity) => void;
}

const statusClass: Record<ActivityStatus, string> = {
  pending: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  submitted: "border-sky-500/30 bg-sky-500/10 text-sky-300",
  confirmed: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  failed: "border-red-500/30 bg-red-500/10 text-red-300",
};

export function ActivityItem({ activity, onRetry }: ActivityItemProps) {
  const { t, i18n } = useTranslation();
  const explorerUrl = activity.transactionHash
    ? getTransactionExplorerUrl(APP_NETWORK.network, activity.transactionHash)
    : null;

  return (
    <div
      data-testid="local-activity-item"
      className="rounded-xl border border-gray-800 bg-night px-3 py-3 sm:px-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-paper">
            {t(`activity.actions.${activity.action}`)} {activity.amount}{" "}
            {activity.asset}
          </p>
          <p className="mt-1 text-xs text-gray-400">
            {activity.vaultName ?? activity.vaultId}
          </p>
        </div>
        <span
          className={`shrink-0 rounded-lg border px-2 py-1 text-xs ${statusClass[activity.status]}`}
        >
          {t(`activity.status.${activity.status}`)}
        </span>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs sm:gap-3">
        <span className="min-w-0 truncate text-gray-400">
          {new Date(activity.timestamp).toLocaleString(i18n.language)}
        </span>
        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:gap-3">
          {activity.status === "failed" && onRetry && (
            <button
              type="button"
              onClick={() => onRetry(activity)}
              className="inline-flex min-h-11 items-center text-amber-400 hover:text-amber-300"
            >
              {t("common.retry")}
            </button>
          )}
          {explorerUrl && (
            <a
              href={explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center text-blue-400 hover:text-blue-300"
            >
              {t("activity.viewTx")}
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
