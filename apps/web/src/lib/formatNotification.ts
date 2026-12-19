import type { TFunction } from "i18next";
import type {
  Notification,
  NotificationKind,
  NotificationSeverity,
} from "@meridian/stellar-sdk-helpers";
import { shortenAddress } from "@meridian/shared";
import en from "../../messages/en.json";
import {
  formatDate,
  formatNumber,
  formatStroops,
  INVALID_DATE_FALLBACK,
} from "./format";

export type NotificationTranslator =
  | TFunction
  | ((key: string, options?: Record<string, unknown>) => string);

function invokeTranslator(
  t: NotificationTranslator,
  key: string,
  options: Record<string, unknown>
): string {
  return (t as (k: string, opts?: Record<string, unknown>) => string)(
    key,
    options
  );
}

export interface VaultLookupItem {
  id: string;
  name: string;
  label?: string;
}

export interface FormatNotificationOptions {
  vaults?: ReadonlyArray<VaultLookupItem>;
  locale?: string;
}

export interface FormattedNotification {
  title: string;
  body: string;
  severityLabel: string;
}

const EN_NOTIFICATIONS = en.notifications;

const GENERIC_FALLBACK_COPY = {
  title: "Vault update",
  body: "A vault event was recorded on {{vaultName}}.",
};

function interpolate(
  template: string,
  values: Record<string, string>
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : ""
  );
}

function translateWithFallback(
  t: NotificationTranslator,
  key: string,
  englishTemplate: string,
  values: Record<string, string> = {}
): string {
  const english = interpolate(englishTemplate, values);
  const translated = invokeTranslator(t, key, {
    ...values,
    defaultValue: english,
  });
  if (
    typeof translated !== "string" ||
    translated.trim() === "" ||
    translated === key
  ) {
    return english;
  }
  return translated;
}

function formatAmount(raw: unknown, locale: string): string {
  if (typeof raw === "bigint") {
    return formatStroops(raw.toString(), locale);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^-?\d+$/.test(trimmed)) {
      return formatStroops(trimmed, locale);
    }
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) {
      return formatNumber(parsed, locale, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
    }
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return formatNumber(raw, locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  return formatNumber(0, locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatAddress(raw: unknown): string {
  if (typeof raw === "string" && raw.trim().length > 0) {
    return shortenAddress(raw.trim());
  }
  return "unknown";
}

function formatLedger(raw: unknown, locale: string): string {
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number(raw)
        : NaN;
  if (Number.isFinite(num)) {
    return formatNumber(num, locale, { maximumFractionDigits: 0 });
  }
  return "0";
}

function resolveVaultName(
  vaultId: string,
  t: NotificationTranslator,
  vaults?: ReadonlyArray<VaultLookupItem>
): string {
  if (vaultId && vaults) {
    const match = vaults.find((v) => v.id === vaultId);
    if (match) {
      if (match.label && !match.name.includes(match.label)) {
        return `${match.name} ${match.label}`;
      }
      return match.name;
    }
  }
  if (vaultId) {
    return vaultId.length > 12 ? shortenAddress(vaultId) : vaultId;
  }
  return translateWithFallback(
    t,
    "notifications.fallbackVaultName",
    EN_NOTIFICATIONS.fallbackVaultName
  );
}

/**
 * Formats a classified vault notification into localised display copy,
 * interpolating amounts, vault names, and shortened addresses. Any missing
 * translation key falls back to the English catalogue and never renders a raw key.
 */
export function formatNotification(
  n: Notification,
  t: NotificationTranslator,
  options: FormatNotificationOptions = {}
): FormattedNotification {
  const locale = options.locale ?? "en";
  const vaultName = resolveVaultName(n.vaultId, t, options.vaults);
  const data = n.data ?? {};

  const values: Record<string, string> = {
    vaultName,
    amount: formatAmount(
      n.kind === "withdraw_confirmed"
        ? (data.usdcOut ?? data.amount)
        : data.amount,
      locale
    ),
    newAdapter: formatAddress(data.newAdapter),
    oldAdapter: formatAddress(data.oldAdapter),
    newAdmin: formatAddress(data.newAdmin),
    caller: formatAddress(data.caller),
    earliestLedger: formatLedger(data.earliestLedger, locale),
  };

  const enKindCopy =
    EN_NOTIFICATIONS.kinds[n.kind as NotificationKind] ?? GENERIC_FALLBACK_COPY;

  const title = translateWithFallback(
    t,
    `notifications.kinds.${n.kind}.title`,
    enKindCopy.title,
    values
  );
  const body = translateWithFallback(
    t,
    `notifications.kinds.${n.kind}.body`,
    enKindCopy.body,
    values
  );

  const enSeverity =
    EN_NOTIFICATIONS.severity[n.severity as NotificationSeverity] ??
    EN_NOTIFICATIONS.severity.info;
  const severityLabel = translateWithFallback(
    t,
    `notifications.severity.${n.severity}`,
    enSeverity
  );

  return { title, body, severityLabel };
}

/**
 * Formats a notification timestamp as a concise relative string ("Just now",
 * "5 minutes ago", "2 hours ago", "3 days ago") or a short localised date for
 * older entries.
 */
export function formatNotificationTime(
  timestamp: string | null,
  t: NotificationTranslator,
  locale: string,
  now: Date = new Date()
): string {
  if (!timestamp) return INVALID_DATE_FALLBACK;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return INVALID_DATE_FALLBACK;

  const diffMs = Math.max(0, now.getTime() - date.getTime());
  const diffMins = Math.floor(diffMs / 60_000);
  if (diffMins < 1) {
    return translateWithFallback(
      t,
      "notifications.time.justNow",
      EN_NOTIFICATIONS.time.justNow
    );
  }
  if (diffMins < 60) {
    const enTemplate =
      diffMins === 1
        ? EN_NOTIFICATIONS.time.minutesAgo_one
        : EN_NOTIFICATIONS.time.minutesAgo_other;
    const translated = invokeTranslator(t, "notifications.time.minutesAgo", {
      count: diffMins,
      defaultValue: interpolate(enTemplate, { count: String(diffMins) }),
    });
    return !translated || translated === "notifications.time.minutesAgo"
      ? interpolate(enTemplate, { count: String(diffMins) })
      : translated;
  }
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) {
    const enTemplate =
      diffHours === 1
        ? EN_NOTIFICATIONS.time.hoursAgo_one
        : EN_NOTIFICATIONS.time.hoursAgo_other;
    const translated = invokeTranslator(t, "notifications.time.hoursAgo", {
      count: diffHours,
      defaultValue: interpolate(enTemplate, { count: String(diffHours) }),
    });
    return !translated || translated === "notifications.time.hoursAgo"
      ? interpolate(enTemplate, { count: String(diffHours) })
      : translated;
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) {
    const enTemplate =
      diffDays === 1
        ? EN_NOTIFICATIONS.time.daysAgo_one
        : EN_NOTIFICATIONS.time.daysAgo_other;
    const translated = invokeTranslator(t, "notifications.time.daysAgo", {
      count: diffDays,
      defaultValue: interpolate(enTemplate, { count: String(diffDays) }),
    });
    return !translated || translated === "notifications.time.daysAgo"
      ? interpolate(enTemplate, { count: String(diffDays) })
      : translated;
  }
  return formatDate(date, locale);
}
