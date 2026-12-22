import { describe, expect, it } from "vitest";
import i18next from "i18next";
import {
  NOTIFICATION_KINDS,
  type Notification,
  type NotificationKind,
} from "@meridian/stellar-sdk-helpers";
import { shortenAddress } from "@meridian/shared";
import en from "../../../messages/en.json";
import fr from "../../../messages/fr.json";
import {
  formatNotification,
  formatNotificationTime,
  type VaultLookupItem,
} from "../../lib/formatNotification";

const VAULTS: VaultLookupItem[] = [
  { id: "meridian-usdc", name: "Meridian", label: "USDC Vault" },
];

const ADAPTER_OLD = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const ADAPTER_NEW = "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBC7X2";
const ADMIN_NEW = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

function makeTranslator(lng: "en" | "fr") {
  const instance = i18next.createInstance();
  void instance.init({
    lng,
    fallbackLng: "en",
    resources: {
      en: { translation: en },
      fr: { translation: fr },
    },
    interpolation: { escapeValue: false },
  });
  return instance.t.bind(instance);
}

function sampleNotification(kind: NotificationKind): Notification {
  const base = {
    id: `evt-${kind}`,
    vaultId: "meridian-usdc",
    ledger: 123456,
    timestamp: "2026-12-19T10:00:00.000Z",
    txHash: "a".repeat(64),
  };

  switch (kind) {
    case "vault_paused":
      return {
        ...base,
        kind,
        severity: "critical",
        audience: "all",
        data: { paused: true },
      };
    case "vault_resumed":
      return {
        ...base,
        kind,
        severity: "info",
        audience: "all",
        data: { paused: false },
      };
    case "migration_started":
      return {
        ...base,
        kind,
        severity: "warning",
        audience: "all",
        data: { newAdapter: ADAPTER_NEW, earliestLedger: 250000 },
      };
    case "migration_completed":
      return {
        ...base,
        kind,
        severity: "info",
        audience: "all",
        data: { oldAdapter: ADAPTER_OLD, newAdapter: ADAPTER_NEW },
      };
    case "adapter_changed":
      return {
        ...base,
        kind,
        severity: "warning",
        audience: "all",
        data: { newAdapter: ADAPTER_NEW },
      };
    case "admin_changed":
      return {
        ...base,
        kind,
        severity: "warning",
        audience: "all",
        data: { phase: "accept", newAdmin: ADMIN_NEW },
      };
    case "deposit_confirmed":
      return {
        ...base,
        kind,
        severity: "info",
        audience: "account",
        data: { caller: ADMIN_NEW, amount: "12505000000" },
      };
    case "withdraw_confirmed":
      return {
        ...base,
        kind,
        severity: "info",
        audience: "account",
        data: {
          caller: ADMIN_NEW,
          shares: "5000000000",
          usdcOut: "5127500000",
        },
      };
  }
}

describe("formatNotification", () => {
  it("renders formatted amounts and vault names for deposit, withdraw, and migration kinds", () => {
    const tEn = makeTranslator("en");

    const deposit = formatNotification(
      sampleNotification("deposit_confirmed"),
      tEn,
      { vaults: VAULTS, locale: "en" }
    );
    expect(deposit.title).toBe("Deposit confirmed");
    expect(deposit.body).toContain("1,250.50");
    expect(deposit.body).toContain("Meridian USDC Vault");
    expect(deposit.severityLabel).toBe("Info");

    const withdraw = formatNotification(
      sampleNotification("withdraw_confirmed"),
      tEn,
      { vaults: VAULTS, locale: "en" }
    );
    expect(withdraw.title).toBe("Withdrawal confirmed");
    expect(withdraw.body).toContain("512.75");
    expect(withdraw.body).toContain("Meridian USDC Vault");

    const migrationStarted = formatNotification(
      sampleNotification("migration_started"),
      tEn,
      { vaults: VAULTS, locale: "en" }
    );
    expect(migrationStarted.title).toBe("Adapter migration started");
    expect(migrationStarted.body).toContain("Meridian USDC Vault");
    expect(migrationStarted.body).toContain(shortenAddress(ADAPTER_NEW));
    expect(migrationStarted.body).toContain("250,000");
    expect(migrationStarted.severityLabel).toBe("Warning");

    const migrationCompleted = formatNotification(
      sampleNotification("migration_completed"),
      tEn,
      { vaults: VAULTS, locale: "en" }
    );
    expect(migrationCompleted.title).toBe("Adapter migration completed");
    expect(migrationCompleted.body).toContain("Meridian USDC Vault");
    expect(migrationCompleted.body).toContain(shortenAddress(ADAPTER_OLD));
    expect(migrationCompleted.body).toContain(shortenAddress(ADAPTER_NEW));
  });

  it("renders French copy with localised formatting", () => {
    const tFr = makeTranslator("fr");

    const deposit = formatNotification(
      sampleNotification("deposit_confirmed"),
      tFr,
      { vaults: VAULTS, locale: "fr" }
    );
    expect(deposit.title).toBe("Dépôt confirmé");
    expect(deposit.body).toContain("Meridian USDC Vault");
    expect(deposit.body).toMatch(/1[\s\u00a0\u202f]250,50/);

    const paused = formatNotification(sampleNotification("vault_paused"), tFr, {
      vaults: VAULTS,
      locale: "fr",
    });
    expect(paused.title).toBe("Coffre en pause");
    expect(paused.severityLabel).toBe("Critique");
  });

  it("falls back to interpolated English text and never renders a raw key when a translation is missing", () => {
    const rawKeyTranslator = (key: string) => key;
    const result = formatNotification(
      sampleNotification("deposit_confirmed"),
      rawKeyTranslator,
      { vaults: VAULTS, locale: "en" }
    );

    expect(result.title).toBe("Deposit confirmed");
    expect(result.body).toContain("1,250.50");
    expect(result.body).toContain("Meridian USDC Vault");
    expect(result.severityLabel).toBe("Info");
    expect(result.title).not.toContain("notifications.");
    expect(result.body).not.toContain("notifications.");
    expect(result.severityLabel).not.toContain("notifications.");
  });

  it("never renders an em dash or colon-led clause across all kinds and locales", () => {
    for (const lng of ["en", "fr"] as const) {
      const t = makeTranslator(lng);
      for (const kind of NOTIFICATION_KINDS) {
        const formatted = formatNotification(sampleNotification(kind), t, {
          vaults: VAULTS,
          locale: lng,
        });
        for (const text of [
          formatted.title,
          formatted.body,
          formatted.severityLabel,
        ]) {
          expect(text.trim().length).toBeGreaterThan(0);
          expect(text).not.toContain("\u2014");
          expect(text).not.toContain(":");
        }
      }
    }
  });
});

describe("formatNotificationTime", () => {
  const now = new Date("2026-12-19T12:00:00.000Z");

  it("formats relative durations cleanly in English", () => {
    const tEn = makeTranslator("en");
    expect(
      formatNotificationTime("2026-12-19T11:59:40.000Z", tEn, "en", now)
    ).toBe("Just now");
    expect(
      formatNotificationTime("2026-12-19T11:55:00.000Z", tEn, "en", now)
    ).toBe("5 minutes ago");
    expect(
      formatNotificationTime("2026-12-19T10:00:00.000Z", tEn, "en", now)
    ).toBe("2 hours ago");
    expect(
      formatNotificationTime("2026-12-17T12:00:00.000Z", tEn, "en", now)
    ).toBe("2 days ago");
    expect(formatNotificationTime(null, tEn, "en", now)).toBe("-");
  });
});
