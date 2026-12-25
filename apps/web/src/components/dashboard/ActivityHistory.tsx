import { useTranslation } from "react-i18next";
import { useActivityStore, type LocalActivity } from "../../store/activity";
import { useWalletStore } from "../../store/wallet";
import { ActivityItem } from "./ActivityItem";

interface ActivityHistoryProps {
  onRetry: (activity: LocalActivity) => void;
}

const PREVIEW_LIMIT = 5;

export function ActivityHistory({ onRetry }: ActivityHistoryProps) {
  const { t } = useTranslation();
  const {
    activities: allActivities,
    latestReceipt,
    dismissReceipt,
  } = useActivityStore();
  const publicKey = useWalletStore((state) => state.publicKey);

  // The store is shared by every account used in this browser, so only the
  // connected wallet's own activity is shown.
  const activities = allActivities.filter(
    (item) => item.publicKey === publicKey
  );
  const receipt = latestReceipt?.publicKey === publicKey ? latestReceipt : null;
  const visibleActivities = activities.slice(0, PREVIEW_LIMIT);
  const hasMore = activities.length > PREVIEW_LIMIT;

  return (
    <div className="px-4 pb-4 space-y-4 sm:px-7 sm:pb-7">
      {receipt && (
        <div
          data-testid="action-receipt"
          className="rounded-xl border border-emerald-800/60 bg-emerald-950/20 p-4"
        >
          <div className="flex items-start justify-between gap-3">
            <h3 className="text-sm font-semibold text-emerald-300">
              {t("activity.receipt")}
            </h3>
            <button
              type="button"
              aria-label={t("activity.dismiss")}
              onClick={dismissReceipt}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center text-xs text-gray-400 hover:text-gray-200 focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none rounded-lg"
            >
              ×
            </button>
          </div>
          <ActivityItem activity={receipt} onRetry={onRetry} />
        </div>
      )}

      {activities.length > 0 && (
        <section aria-label={t("activity.title")}>
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
              {t("activity.title")}
            </h3>
            {hasMore && (
              <a
                href="/app/activity"
                className="inline-flex min-h-11 items-center text-xs font-medium text-emerald-300 hover:text-emerald-200 focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none rounded"
              >
                {t("activity.viewAll")}
              </a>
            )}
          </div>
          <div className="space-y-2">
            {visibleActivities.map((item) => (
              <ActivityItem key={item.id} activity={item} onRetry={onRetry} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
