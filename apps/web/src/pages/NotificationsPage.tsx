import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  NOTIFICATION_KINDS,
  type NotificationKind,
  type NotificationSeverity,
} from "@meridian/stellar-sdk-helpers";
import { useVaults } from "../hooks/useVaults";
import { api } from "../lib/api";
import { useWalletStore } from "../store/wallet";
import {
  useNotificationStore,
  type StoredNotification,
} from "../store/notifications";

type ReadFilter = "all" | "read" | "unread";
const NOTIFICATION_SEVERITIES = ["info", "warning", "critical"] as const;

function parseKindFilter(value: string): NotificationKind | "all" {
  return value === "all"
    ? "all"
    : (NOTIFICATION_KINDS.find((kind) => kind === value) ?? "all");
}

function parseSeverityFilter(
  value: string
): NotificationSeverity | "all" {
  return value === "all"
    ? "all"
    : (NOTIFICATION_SEVERITIES.find((severity) => severity === value) ?? "all");
}

function parseReadFilter(value: string): ReadFilter {
  return value === "read" || value === "unread" ? value : "all";
}

async function fetchEventWindow(vaultId: string, beforeLedger?: number) {
  const first = await api.getVaultEvents(vaultId, beforeLedger);
  if (first.startLedger === undefined) {
    throw new Error("Initial vault event response omitted its ledger range");
  }
  const events = [...first.events];
  const seenCursors = new Set<string>();
  let cursor = first.nextCursor;
  while (cursor) {
    if (seenCursors.has(cursor)) {
      throw new Error("Vault event pagination returned a repeated cursor");
    }
    seenCursors.add(cursor);
    const next = await api.getVaultEvents(vaultId, undefined, cursor);
    events.push(...next.events);
    cursor = next.nextCursor;
  }
  return { ...first, startLedger: first.startLedger, events };
}

function EventLoader({
  vaultId,
  account,
  onLoaded,
  onFailed,
}: {
  vaultId: string;
  account: string | null;
  onLoaded: (vaultId: string) => void;
  onFailed: (vaultId: string) => void;
}) {
  const { data, error, refetch } = useQuery({
    queryKey: ["vaultEvents", vaultId],
    queryFn: () => fetchEventWindow(vaultId),
    staleTime: 60_000,
    retry: 1,
  });
  const ingest = useNotificationStore((state) => state.ingest);
  const { t } = useTranslation();

  useEffect(() => {
    if (error) {
      onLoaded(vaultId);
      onFailed(vaultId);
      return;
    }
    if (!data) return;
    ingest(data.events, vaultId, account, data.startLedger);
    onLoaded(vaultId);
  }, [account, data, error, ingest, onFailed, onLoaded, vaultId]);

  if (error) {
    return (
      <div role="alert" className="mb-3 text-sm text-red-300">
        <p>{t("notifications.page.loadError", { vault: vaultId })}</p>
        <button
          type="button"
          onClick={() => void refetch()}
          className="mt-1 min-h-11 underline focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
        >
          {t("common.retry")}
        </button>
      </div>
    );
  }
  return null;
}

function notificationTime(item: StoredNotification): number {
  const timestamp = item.timestamp ? Date.parse(item.timestamp) : NaN;
  return Number.isFinite(timestamp) ? timestamp : item.ledger;
}

export function groupNotificationsByDay(
  notifications: readonly StoredNotification[],
  language: string,
  unknownDateLabel = "Unknown date"
): Array<{ key: string; label: string; items: StoredNotification[] }> {
  const groups = new Map<string, StoredNotification[]>();
  for (const notification of [...notifications].sort(
    (a, b) => notificationTime(b) - notificationTime(a)
  )) {
    const date = notification.timestamp
      ? new Date(notification.timestamp)
      : null;
    const key =
      date && !Number.isNaN(date.getTime())
        ? date.toLocaleDateString(language, {
            year: "numeric",
            month: "long",
            day: "numeric",
          })
        : unknownDateLabel;
    const items = groups.get(key) ?? [];
    items.push(notification);
    groups.set(key, items);
  }
  return Array.from(groups, ([label, items]) => ({ key: label, label, items }));
}

export function NotificationsPage() {
  const { t, i18n } = useTranslation();
  const {
    data: vaultData,
    isLoading: vaultsLoading,
    isError: vaultsError,
  } = useVaults();
  const { publicKey } = useWalletStore();
  const notifications = useNotificationStore((state) => state.notifications);
  const oldestLedgerByVault = useNotificationStore(
    (state) => state.oldestLedgerByVault
  );
  const mutedByAccount = useNotificationStore((state) => state.muted);
  const markAllRead = useNotificationStore((state) => state.markAllRead);
  const setMuted = useNotificationStore((state) => state.setMuted);
  const ingest = useNotificationStore((state) => state.ingest);
  const muted = mutedByAccount[publicKey ?? ""] ?? [];
  const vaults = useMemo(
    () => (vaultData?.vaults ?? []).filter((vault) => vault.protocol === "meridian"),
    [vaultData?.vaults]
  );
  const [loadedVaults, setLoadedVaults] = useState<Set<string>>(
    () => new Set()
  );
  const [failedVaults, setFailedVaults] = useState<Set<string>>(
    () => new Set()
  );
  const [kind, setKind] = useState<NotificationKind | "all">("all");
  const [severity, setSeverity] = useState<NotificationSeverity | "all">(
    "all"
  );
  const [vaultId, setVaultId] = useState("all");
  const [readState, setReadState] = useState<ReadFilter>("all");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState(false);

  const onLoaded = useCallback((id: string) => {
    setLoadedVaults((current) => new Set(current).add(id));
    setFailedVaults((current) => {
      if (!current.has(id)) return current;
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  }, []);
  const onFailed = useCallback((id: string) => {
    setFailedVaults((current) => new Set(current).add(id));
  }, []);

  const filtered = useMemo(
    () =>
      notifications.filter(
        (item) =>
          (kind === "all" || item.kind === kind) &&
          (severity === "all" || item.severity === severity) &&
          (vaultId === "all" || item.vaultId === vaultId) &&
          (readState === "all" ||
            (readState === "read" ? item.read : !item.read))
      ),
    [kind, notifications, readState, severity, vaultId]
  );
  const groups = useMemo(
    () =>
      groupNotificationsByDay(
        filtered,
        i18n.language,
        t("notifications.page.unknownDate")
      ),
    [filtered, i18n.language, t]
  );
  const hasOlder = vaults.some(
    (vault) =>
      (oldestLedgerByVault[vault.id] ?? 0) > 1 &&
      loadedVaults.has(vault.id)
  );
  const loading =
    vaultsLoading ||
    (vaults.length > 0 && vaults.some((v) => !loadedVaults.has(v.id)));

  const loadOlder = async () => {
    const olderVaults = vaults.filter(
      (vault) => (oldestLedgerByVault[vault.id] ?? 0) > 1
    );
    setLoadingOlder(true);
    setOlderError(false);
    try {
      const pages = await Promise.all(
        olderVaults.map(async (vault) => ({
          vaultId: vault.id,
          data: await fetchEventWindow(
            vault.id,
            oldestLedgerByVault[vault.id]
          ),
        }))
      );
      for (const page of pages) {
        ingest(
          page.data.events,
          page.vaultId,
          publicKey,
          page.data.startLedger,
          true
        );
        onLoaded(page.vaultId);
      }
    } catch {
      setOlderError(true);
    } finally {
      setLoadingOlder(false);
    }
  };

  const renderFilter = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    options: Array<{ value: string; label: string }>
  ) => (
    <label className="flex flex-col gap-1 text-sm text-gray-300">
      {label}
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-11 rounded-lg border border-gray-700 bg-deep px-3 text-paper focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="min-h-[100dvh] bg-night text-paper">
      <header className="sticky top-0 z-10 border-b border-gray-800 bg-deep/95 px-4 py-4">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4">
          <a
            href="/app/"
            className="rounded text-sm text-gray-300 hover:text-paper focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
          >
            {t("notifications.page.back")}
          </a>
          <span className="font-bold">{t("header.title")}</span>
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-3xl px-4 py-8 outline-none"
      >
        <h1 className="mb-6 text-2xl font-bold">
          {t("notifications.page.title")}
        </h1>
        {vaults.map((vault) => (
          <EventLoader
            key={vault.id}
            vaultId={vault.id}
            account={publicKey}
            onLoaded={onLoaded}
            onFailed={onFailed}
          />
        ))}
        {vaultsError && (
          <p role="alert" className="mb-4 text-sm text-red-300">
            {t("notifications.page.vaultsError")}
          </p>
        )}
        <section
          aria-labelledby="notification-preferences-heading"
          className="mb-6 rounded-xl border border-gray-800 p-4"
        >
          <h2
            id="notification-preferences-heading"
            className="font-semibold"
          >
            {t("notifications.page.preferences")}
          </h2>
          <p className="mt-1 text-sm text-gray-400">
            {t("notifications.page.preferencesDescription")}
          </p>
          <fieldset
            aria-labelledby="notification-preferences-heading"
            className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2"
          >
            {NOTIFICATION_KINDS.map((value) => {
              const unmutable =
                value === "vault_paused" || value === "admin_changed";
              return (
                <label
                  key={value}
                  className="flex min-h-11 items-center gap-3 text-sm text-gray-200"
                >
                  <input
                    type="checkbox"
                    checked={!unmutable && muted.includes(value)}
                    disabled={unmutable}
                    onChange={(event) =>
                      setMuted(publicKey, value, event.target.checked)
                    }
                    className="size-4 accent-emerald-500 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
                  />
                  <span>{t(`notifications.kinds.${value}`)}</span>
                  {unmutable && (
                    <span className="text-xs text-gray-400">
                      {t("notifications.page.alwaysOn")}
                    </span>
                  )}
                </label>
              );
            })}
          </fieldset>
        </section>
        <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {renderFilter(
            t("notifications.page.kind"),
            kind,
            (value) => setKind(parseKindFilter(value)),
            [
              { value: "all", label: t("notifications.page.all") },
              ...NOTIFICATION_KINDS.map((value) => ({
                value,
                label: t(`notifications.kinds.${value}`),
              })),
            ]
          )}
          {renderFilter(
            t("notifications.page.severity"),
            severity,
            (value) => setSeverity(parseSeverityFilter(value)),
            [
              { value: "all", label: t("notifications.page.all") },
              ...NOTIFICATION_SEVERITIES.map((value) => ({
                value,
                label: t(`notifications.severity.${value}`),
              })),
            ]
          )}
          {renderFilter(
            t("notifications.page.vault"),
            vaultId,
            setVaultId,
            [
              { value: "all", label: t("notifications.page.all") },
              ...vaults.map((vault) => ({
                value: vault.id,
                label: vault.label,
              })),
            ]
          )}
          {renderFilter(
            t("notifications.page.readState"),
            readState,
            (value) => setReadState(parseReadFilter(value)),
            [
              { value: "all", label: t("notifications.page.all") },
              { value: "unread", label: t("notifications.page.unread") },
              { value: "read", label: t("notifications.page.read") },
            ]
          )}
        </div>
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm text-gray-400">
            {t("notifications.page.count", { count: filtered.length })}
          </span>
          <button
            type="button"
            onClick={markAllRead}
            disabled={!notifications.some((item) => !item.read)}
            className="min-h-11 rounded-lg border border-gray-700 px-4 text-sm text-paper hover:border-gray-500 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
          >
            {t("notifications.page.markAllRead")}
          </button>
        </div>
        {loading && (
          <p role="status" className="py-6 text-sm text-gray-400">
            {t("notifications.page.loading")}
          </p>
        )}
        {!loading &&
          !vaultsError &&
          failedVaults.size === 0 &&
          notifications.length === 0 && (
          <p className="rounded-xl border border-gray-800 p-6 text-gray-300">
            {t("notifications.page.empty")}
          </p>
        )}
        {!loading && notifications.length > 0 && filtered.length === 0 && (
          <p className="rounded-xl border border-gray-800 p-6 text-gray-300">
            {t("notifications.page.noMatches")}
          </p>
        )}
        <div className="space-y-8">
          {groups.map((group) => (
            <section key={group.key} aria-label={group.label}>
              {group.label && (
                <h2 className="mb-3 text-sm font-semibold text-gray-400">
                  {group.label}
                </h2>
              )}
              <ul className="space-y-3">
                {group.items.map((item) => (
                  <li
                    key={item.id}
                    className={`rounded-xl border p-4 ${
                      item.read
                        ? "border-gray-800 bg-deep/60"
                        : "border-emerald-800 bg-deep"
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <h3 className="font-semibold">
                        {t(`notifications.kinds.${item.kind}`)}
                      </h3>
                      <span className="text-xs text-gray-400">
                        {t(`notifications.severity.${item.severity}`)}
                      </span>
                    </div>
                    <p className="mt-2 text-sm text-gray-300">
                      {vaults.find((vault) => vault.id === item.vaultId)?.label ??
                        item.vaultId}
                    </p>
                    {item.timestamp && (
                      <time
                        className="mt-1 block text-xs text-gray-500"
                        dateTime={item.timestamp}
                      >
                        {new Date(item.timestamp).toLocaleString(i18n.language)}
                      </time>
                    )}
                    <span className="sr-only">
                      {item.read
                        ? t("notifications.page.read")
                        : t("notifications.page.unread")}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        {olderError && (
          <p role="alert" className="mt-6 text-sm text-red-300">
            {t("notifications.page.olderError")}
          </p>
        )}
        {hasOlder && (
          <button
            type="button"
            onClick={() => void loadOlder()}
            disabled={loadingOlder}
            className="mt-8 min-h-11 w-full rounded-lg border border-gray-700 px-4 text-sm text-paper hover:border-gray-500 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
          >
            {loadingOlder
              ? t("notifications.page.loadingOlder")
              : t("notifications.page.loadOlder")}
          </button>
        )}
      </main>
    </div>
  );
}
