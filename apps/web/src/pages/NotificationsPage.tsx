import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  NOTIFICATION_KINDS,
  type Notification,
  type NotificationKind,
  type NotificationSeverity,
} from "@meridian/stellar-sdk-helpers";
import { useVaults } from "../hooks/useVaults";
import { useWalletStore } from "../store/wallet";
import {
  resolveNotificationAccount,
  useNotificationsStore,
} from "../store/notifications";

type ReadFilter = "all" | "read" | "unread";
const NOTIFICATION_SEVERITIES = ["info", "warning", "critical"] as const;
const UNMUTABLE_KINDS = new Set<NotificationKind>([
  "vault_paused",
  "admin_changed",
]);
const NO_ITEMS: Notification[] = [];
const NO_READ_IDS: string[] = [];
const NO_MUTED_KINDS: NotificationKind[] = [];

function parseKindFilter(value: string): NotificationKind | "all" {
  return value === "all"
    ? "all"
    : (NOTIFICATION_KINDS.find((kind) => kind === value) ?? "all");
}

function parseSeverityFilter(value: string): NotificationSeverity | "all" {
  return value === "all"
    ? "all"
    : (NOTIFICATION_SEVERITIES.find((severity) => severity === value) ?? "all");
}

function parseReadFilter(value: string): ReadFilter {
  return value === "read" || value === "unread" ? value : "all";
}

function notificationTime(item: Notification): number {
  const timestamp = item.timestamp ? Date.parse(item.timestamp) : NaN;
  return Number.isFinite(timestamp) ? timestamp : item.ledger;
}

export function groupNotificationsByDay(
  notifications: readonly Notification[],
  language: string,
  unknownDateLabel = "Unknown date"
): Array<{ key: string; label: string; items: Notification[] }> {
  const groups = new Map<string, Notification[]>();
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
  const { connected, publicKey } = useWalletStore();
  const accountKey = resolveNotificationAccount(connected ? publicKey : null);
  const items = useNotificationsStore(
    (state) => state.accounts[accountKey]?.items ?? NO_ITEMS
  );
  const readIds = useNotificationsStore(
    (state) => state.accounts[accountKey]?.readIds ?? NO_READ_IDS
  );
  const muted = useNotificationsStore(
    (state) => state.muted[accountKey] ?? NO_MUTED_KINDS
  );
  const markAllRead = useNotificationsStore((state) => state.markAllRead);
  const setMuted = useNotificationsStore((state) => state.setMuted);
  const vaults = vaultData?.vaults ?? [];
  const readSet = useMemo(() => new Set(readIds), [readIds]);
  const [kind, setKind] = useState<NotificationKind | "all">("all");
  const [severity, setSeverity] = useState<NotificationSeverity | "all">("all");
  const [vaultId, setVaultId] = useState("all");
  const [readState, setReadState] = useState<ReadFilter>("all");

  const hasUnread = items.some((item) => !readSet.has(item.id));
  const filtered = useMemo(
    () =>
      items.filter(
        (item) =>
          (kind === "all" || item.kind === kind) &&
          (severity === "all" || item.severity === severity) &&
          (vaultId === "all" || item.vaultId === vaultId) &&
          (readState === "all" ||
            (readState === "read"
              ? readSet.has(item.id)
              : !readSet.has(item.id)))
      ),
    [items, kind, readSet, readState, severity, vaultId]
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
        {vaultsError && (
          <p role="alert" className="mb-4 text-sm text-red-300">
            {t("notifications.page.vaultsError")}
          </p>
        )}
        <section
          aria-labelledby="notification-preferences-heading"
          className="mb-6 rounded-xl border border-gray-800 p-4"
        >
          <h2 id="notification-preferences-heading" className="font-semibold">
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
              const unmutable = UNMUTABLE_KINDS.has(value);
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
                      setMuted(accountKey, value, event.target.checked)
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
          {renderFilter(t("notifications.page.vault"), vaultId, setVaultId, [
            { value: "all", label: t("notifications.page.all") },
            ...vaults.map((vault) => ({
              value: vault.id,
              label: vault.label,
            })),
          ])}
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
            onClick={() => markAllRead(accountKey)}
            disabled={!hasUnread}
            className="min-h-11 rounded-lg border border-gray-700 px-4 text-sm text-paper hover:border-gray-500 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
          >
            {t("notifications.page.markAllRead")}
          </button>
        </div>
        {vaultsLoading && (
          <p role="status" className="py-6 text-sm text-gray-400">
            {t("notifications.page.loading")}
          </p>
        )}
        {!vaultsLoading && !vaultsError && items.length === 0 && (
          <p className="rounded-xl border border-gray-800 p-6 text-gray-300">
            {t("notifications.page.empty")}
          </p>
        )}
        {!vaultsLoading && items.length > 0 && filtered.length === 0 && (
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
                {group.items.map((item) => {
                  const read = readSet.has(item.id);
                  return (
                    <li
                      key={item.id}
                      className={`rounded-xl border p-4 ${
                        read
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
                        {vaults.find((vault) => vault.id === item.vaultId)
                          ?.label ?? item.vaultId}
                      </p>
                      {item.timestamp && (
                        <time
                          className="mt-1 block text-xs text-gray-500"
                          dateTime={item.timestamp}
                        >
                          {new Date(item.timestamp).toLocaleString(
                            i18n.language
                          )}
                        </time>
                      )}
                      <span className="sr-only">
                        {read
                          ? t("notifications.page.read")
                          : t("notifications.page.unread")}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      </main>
    </div>
  );
}
