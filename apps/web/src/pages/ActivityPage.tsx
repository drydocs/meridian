import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { APP_NETWORK } from "@meridian/shared";
import {
  useActivityStore,
  type ActivityAction,
  type ActivityStatus,
  type LocalActivity,
} from "../store/activity";
import { useWalletStore } from "../store/wallet";
import { usePositionHistory } from "../hooks/usePositionHistory";
import { WalletConnect } from "../components/onboarding/WalletConnect";
import { ActivityItem } from "../components/dashboard/ActivityItem";
import { getTransactionExplorerUrl } from "../lib/explorer";
import { toCsv } from "../lib/csv";
import { downloadTextFile } from "../lib/download";
import type { PositionSnapshot } from "../lib/api";

const PAGE_SIZE = 25;

export function buildTransactionsCsv(
  activities: readonly LocalActivity[]
): string {
  const header = [
    "timestamp_iso",
    "action",
    "amount",
    "asset",
    "vault_id",
    "vault_name",
    "status",
    "transaction_hash",
    "explorer_url",
  ];
  const rows = activities.map((item) => [
    item.timestamp,
    item.action,
    item.amount,
    item.asset,
    item.vaultId,
    item.vaultName ?? "",
    item.status,
    item.transactionHash ?? "",
    item.transactionHash
      ? getTransactionExplorerUrl(APP_NETWORK.network, item.transactionHash)
      : "",
  ]);
  return toCsv([header, ...rows]);
}

export function buildEarningsCsv(
  snapshots: readonly PositionSnapshot[]
): string {
  const vaultIds = Array.from(
    new Set(snapshots.flatMap((snap) => snap.vaults.map((v) => v.vaultId)))
  ).sort();

  const header = [
    "timestamp_iso",
    "total_value",
    "total_earned",
    ...vaultIds.map((id) => `vault_${id}`),
  ];

  const rows = snapshots.map((snap) => {
    const byVault = new Map(snap.vaults.map((v) => [v.vaultId, v.value]));
    return [
      new Date(snap.timestamp).toISOString(),
      snap.totalValue,
      snap.totalEarned,
      ...vaultIds.map((id) => byVault.get(id) ?? ""),
    ];
  });

  return toCsv([header, ...rows]);
}

function shortPublicKey(publicKey: string): string {
  if (publicKey.length <= 10) return publicKey;
  return `${publicKey.slice(0, 4)}-${publicKey.slice(-4)}`;
}

/**
 * Converts a `YYYY-MM-DD` date input value into the start or end of that day
 * in the local time zone, matching how row timestamps are displayed.
 */
function localDayBound(value: string, endOfDay: boolean): number | null {
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return null;
  const date = endOfDay
    ? new Date(year, month - 1, day, 23, 59, 59, 999)
    : new Date(year, month - 1, day, 0, 0, 0, 0);
  const ms = date.getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function ActivityPage() {
  const { t, i18n } = useTranslation();
  const publicKey = useWalletStore((state) => state.publicKey);
  const allActivities = useActivityStore((state) => state.activities);
  const clearForAccount = useActivityStore((state) => state.clearForAccount);
  const { data: snapshots = [] } = usePositionHistory(publicKey, 90);

  const [actionFilter, setActionFilter] = useState<"all" | ActivityAction>(
    "all"
  );
  const [statusFilter, setStatusFilter] = useState<"all" | ActivityStatus>(
    "all"
  );
  const [vaultFilter, setVaultFilter] = useState<string>("all");
  const [fromDate, setFromDate] = useState<string>("");
  const [toDate, setToDate] = useState<string>("");
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_SIZE);

  const toggleLanguage = useCallback(() => {
    const newLang = i18n.language === "en" ? "fr" : "en";
    i18n.changeLanguage(newLang);
    localStorage.setItem("language", newLang);
  }, [i18n]);

  // Only show rows belonging to the currently connected wallet.
  const accountActivities = useMemo(
    () =>
      publicKey
        ? allActivities.filter((item) => item.publicKey === publicKey)
        : [],
    [allActivities, publicKey]
  );

  const vaultOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of accountActivities) {
      if (!map.has(item.vaultId)) {
        map.set(item.vaultId, item.vaultName ?? item.vaultId);
      }
    }
    return Array.from(map.entries());
  }, [accountActivities]);

  const filteredActivities = useMemo(() => {
    const fromMs = fromDate ? localDayBound(fromDate, false) : null;
    const toMs = toDate ? localDayBound(toDate, true) : null;

    return accountActivities.filter((item) => {
      if (actionFilter !== "all" && item.action !== actionFilter) return false;
      if (statusFilter !== "all" && item.status !== statusFilter) return false;
      if (vaultFilter !== "all" && item.vaultId !== vaultFilter) return false;
      if (fromMs !== null || toMs !== null) {
        const ts = Date.parse(item.timestamp);
        if (!Number.isFinite(ts)) return false;
        if (fromMs !== null && ts < fromMs) return false;
        if (toMs !== null && ts > toMs) return false;
      }
      return true;
    });
  }, [
    accountActivities,
    actionFilter,
    statusFilter,
    vaultFilter,
    fromDate,
    toDate,
  ]);

  const visibleActivities = useMemo(
    () => filteredActivities.slice(0, visibleCount),
    [filteredActivities, visibleCount]
  );

  const groupedByMonth = useMemo(() => {
    const formatter = new Intl.DateTimeFormat(i18n.language, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
    const groups: { key: string; label: string; items: LocalActivity[] }[] = [];
    const byKey = new Map<string, LocalActivity[]>();

    for (const item of visibleActivities) {
      const date = new Date(item.timestamp);
      const valid = Number.isFinite(date.getTime());
      const key = valid
        ? `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`
        : "unknown";
      let list = byKey.get(key);
      if (!list) {
        list = [];
        byKey.set(key, list);
        groups.push({
          key,
          label: valid
            ? formatter.format(date)
            : t("activity.page.unknownDate"),
          items: list,
        });
      }
      list.push(item);
    }
    return groups;
  }, [i18n.language, t, visibleActivities]);

  const handleDownloadTransactions = useCallback(() => {
    if (!publicKey) return;
    const date = new Date().toISOString().slice(0, 10);
    const filename = `meridian-activity-${shortPublicKey(publicKey)}-${date}.csv`;
    downloadTextFile(
      filename,
      buildTransactionsCsv(filteredActivities),
      "text/csv;charset=utf-8"
    );
  }, [filteredActivities, publicKey]);

  const handleDownloadEarnings = useCallback(() => {
    if (!publicKey) return;
    const date = new Date().toISOString().slice(0, 10);
    const filename = `meridian-earnings-${shortPublicKey(publicKey)}-${date}.csv`;
    downloadTextFile(
      filename,
      buildEarningsCsv(snapshots),
      "text/csv;charset=utf-8"
    );
  }, [publicKey, snapshots]);

  const hasMore = visibleCount < filteredActivities.length;

  return (
    <div className="min-h-[100dvh] bg-night text-paper">
      <header className="sticky top-0 z-50 pt-safe">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 pt-2 sm:pt-4">
          <div className="flex items-center justify-between gap-2 rounded-full border border-gray-700/80 bg-deep/95 py-2 pl-5 pr-2 backdrop-blur-sm">
            <div className="flex items-center gap-4">
              <a
                href="/app"
                className="font-extrabold text-base sm:text-lg tracking-tight text-paper hover:text-emerald-300 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none rounded"
              >
                {t("header.title")}
              </a>
              <a
                href="/app"
                className="inline-flex min-h-11 items-center text-xs font-medium text-gray-300 hover:text-paper focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none rounded"
              >
                {t("activity.page.backToDashboard")}
              </a>
            </div>
            <div className="flex min-w-0 items-center justify-end gap-2">
              <WalletConnect />
              <button
                type="button"
                onClick={toggleLanguage}
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-gray-700 bg-paper/[0.04] text-xs font-semibold text-gray-300 hover:text-paper hover:border-gray-600 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
              >
                {i18n.language === "en" ? "FR" : "EN"}
              </button>
            </div>
          </div>
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="max-w-3xl mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-6 outline-none"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-paper">
              {t("activity.page.title")}
            </h1>
            <p className="mt-1 text-sm text-gray-300">
              {t("activity.page.subtitle")}
            </p>
          </div>
          {publicKey && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDownloadTransactions}
                disabled={filteredActivities.length === 0}
                className="inline-flex min-h-11 items-center rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none"
              >
                {t("activity.page.downloadTransactionsCsv")}
              </button>
              <button
                type="button"
                onClick={handleDownloadEarnings}
                disabled={snapshots.length === 0}
                className="inline-flex min-h-11 items-center rounded-xl border border-gray-700 bg-deep px-4 py-2 text-xs font-semibold text-gray-200 hover:border-gray-500 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none"
              >
                {t("activity.page.downloadEarningsCsv")}
              </button>
            </div>
          )}
        </div>

        {!publicKey ? (
          <section className="rounded-2xl border border-gray-800 bg-deep p-6 text-center">
            <p className="text-sm text-gray-300">
              {t("activity.page.connectPrompt")}
            </p>
          </section>
        ) : (
          <>
            <section
              aria-label={t("activity.page.filtersLabel")}
              className="rounded-2xl border border-gray-800 bg-deep p-4 sm:p-5"
            >
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="activity-filter-action"
                    className="text-xs font-medium text-gray-300"
                  >
                    {t("activity.page.actionLabel")}
                  </label>
                  <select
                    id="activity-filter-action"
                    value={actionFilter}
                    onChange={(e) => {
                      setActionFilter(e.target.value as "all" | ActivityAction);
                      setVisibleCount(PAGE_SIZE);
                    }}
                    className="min-h-11 rounded-lg border border-gray-700 bg-night px-3 text-xs text-paper focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none"
                  >
                    <option value="all">{t("activity.page.allActions")}</option>
                    <option value="deposit">
                      {t("activity.actions.deposit")}
                    </option>
                    <option value="withdraw">
                      {t("activity.actions.withdraw")}
                    </option>
                  </select>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="activity-filter-status"
                    className="text-xs font-medium text-gray-300"
                  >
                    {t("activity.page.statusLabel")}
                  </label>
                  <select
                    id="activity-filter-status"
                    value={statusFilter}
                    onChange={(e) => {
                      setStatusFilter(e.target.value as "all" | ActivityStatus);
                      setVisibleCount(PAGE_SIZE);
                    }}
                    className="min-h-11 rounded-lg border border-gray-700 bg-night px-3 text-xs text-paper focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none"
                  >
                    <option value="all">
                      {t("activity.page.allStatuses")}
                    </option>
                    <option value="pending">
                      {t("activity.status.pending")}
                    </option>
                    <option value="submitted">
                      {t("activity.status.submitted")}
                    </option>
                    <option value="confirmed">
                      {t("activity.status.confirmed")}
                    </option>
                    <option value="failed">
                      {t("activity.status.failed")}
                    </option>
                  </select>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="activity-filter-vault"
                    className="text-xs font-medium text-gray-300"
                  >
                    {t("activity.page.vaultLabel")}
                  </label>
                  <select
                    id="activity-filter-vault"
                    value={vaultFilter}
                    onChange={(e) => {
                      setVaultFilter(e.target.value);
                      setVisibleCount(PAGE_SIZE);
                    }}
                    className="min-h-11 rounded-lg border border-gray-700 bg-night px-3 text-xs text-paper focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none"
                  >
                    <option value="all">{t("activity.page.allVaults")}</option>
                    {vaultOptions.map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="activity-filter-from"
                    className="text-xs font-medium text-gray-300"
                  >
                    {t("activity.page.fromDateLabel")}
                  </label>
                  <input
                    id="activity-filter-from"
                    type="date"
                    value={fromDate}
                    onChange={(e) => {
                      setFromDate(e.target.value);
                      setVisibleCount(PAGE_SIZE);
                    }}
                    className="min-h-11 rounded-lg border border-gray-700 bg-night px-3 text-xs text-paper focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none"
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="activity-filter-to"
                    className="text-xs font-medium text-gray-300"
                  >
                    {t("activity.page.toDateLabel")}
                  </label>
                  <input
                    id="activity-filter-to"
                    type="date"
                    value={toDate}
                    onChange={(e) => {
                      setToDate(e.target.value);
                      setVisibleCount(PAGE_SIZE);
                    }}
                    className="min-h-11 rounded-lg border border-gray-700 bg-night px-3 text-xs text-paper focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none"
                  />
                </div>
              </div>

              {accountActivities.length > 0 && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-gray-800 pt-3 text-xs text-gray-300">
                  <span>
                    {t("activity.page.showingCount", {
                      shown: visibleActivities.length,
                      total: filteredActivities.length,
                    })}
                  </span>
                  {confirmingClear ? (
                    <div
                      role="alertdialog"
                      aria-label={t("activity.page.clearHistoryPrompt")}
                      className="flex flex-wrap items-center gap-2"
                    >
                      <span>{t("activity.page.clearHistoryPrompt")}</span>
                      <button
                        type="button"
                        onClick={() => {
                          clearForAccount(publicKey);
                          setConfirmingClear(false);
                        }}
                        className="inline-flex min-h-11 items-center rounded px-2 text-xs font-semibold text-red-300 hover:text-red-200 focus-visible:ring-2 focus-visible:ring-red-400 focus-visible:outline-none"
                      >
                        {t("activity.page.clearHistoryConfirm")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmingClear(false)}
                        className="inline-flex min-h-11 items-center rounded px-2 text-xs text-gray-300 hover:text-paper focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none"
                      >
                        {t("activity.page.clearHistoryCancel")}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmingClear(true)}
                      className="inline-flex min-h-11 items-center text-xs text-red-300 hover:text-red-200 focus-visible:ring-2 focus-visible:ring-red-400 focus-visible:outline-none rounded"
                    >
                      {t("activity.page.clearHistory")}
                    </button>
                  )}
                </div>
              )}
            </section>

            {filteredActivities.length === 0 ? (
              <section className="rounded-2xl border border-gray-800 bg-deep p-6 text-center">
                <p className="text-sm text-gray-300">
                  {t("activity.page.empty")}
                </p>
              </section>
            ) : (
              <div className="space-y-6">
                {groupedByMonth.map((group) => (
                  <section
                    key={group.key}
                    aria-label={group.label}
                    className="space-y-3"
                  >
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-gray-300">
                      {group.label}
                    </h2>
                    <div className="space-y-2">
                      {group.items.map((item) => (
                        <ActivityItem key={item.id} activity={item} />
                      ))}
                    </div>
                  </section>
                ))}

                {hasMore && (
                  <div className="flex justify-center pt-2">
                    <button
                      type="button"
                      onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                      className="inline-flex min-h-11 items-center rounded-xl border border-gray-700 bg-deep px-5 py-2 text-xs font-semibold text-paper hover:border-gray-500 focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none"
                    >
                      {t("activity.page.loadMore")}
                    </button>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
