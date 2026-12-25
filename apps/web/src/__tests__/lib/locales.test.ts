import { describe, expect, it } from "vitest";
import { NOTIFICATION_KINDS } from "@meridian/stellar-sdk-helpers";
import en from "../../../messages/en.json";
import fr from "../../../messages/fr.json";

const SEVERITIES = ["info", "warning", "critical"] as const;

interface NotificationLocale {
  notifications?: {
    severity?: Record<string, string>;
    kinds?: Record<string, { title?: string; body?: string }>;
  };
}

function assertNotificationCatalogueCoverage(
  kinds: readonly string[],
  locales: ReadonlyArray<{ code: string; data: NotificationLocale }>
) {
  for (const { code, data } of locales) {
    const section = data.notifications;
    if (!section) {
      throw new Error(`Missing notifications section in locale "${code}"`);
    }
    for (const kind of kinds) {
      const entry = section.kinds?.[kind];
      if (!entry?.title?.trim() || !entry?.body?.trim()) {
        throw new Error(
          `Missing notification copy for kind "${kind}" in locale "${code}"`
        );
      }
    }
    for (const severity of SEVERITIES) {
      if (!section.severity?.[severity]?.trim()) {
        throw new Error(
          `Missing notification severity "${severity}" in locale "${code}"`
        );
      }
    }
  }
}

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    out.push(value);
  } else if (value && typeof value === "object") {
    for (const child of Object.values(value as Record<string, unknown>)) {
      collectStrings(child, out);
    }
  }
  return out;
}

describe("freshness and connectivity translations", () => {
  it("defines the required labels in both supported locales", () => {
    for (const locale of [en, fr]) {
      expect(locale.status.stale).toBeTruthy();
      expect(locale.status.lastUpdated).toBeTruthy();
      expect(locale.status.offlineBanner).toBeTruthy();
    }
  });
});

describe("notification translations", () => {
  const supportedLocales = [
    { code: "en", data: en as NotificationLocale },
    { code: "fr", data: fr as NotificationLocale },
  ];

  it("defines title and body for every kind in NOTIFICATION_KINDS and every severity in EN and FR", () => {
    expect(() =>
      assertNotificationCatalogueCoverage(NOTIFICATION_KINDS, supportedLocales)
    ).not.toThrow();
  });

  it("fails the iteration check when a kind has no entry in the locales", () => {
    const extendedKinds = [...NOTIFICATION_KINDS, "untranslated_future_kind"];
    expect(() =>
      assertNotificationCatalogueCoverage(extendedKinds, supportedLocales)
    ).toThrow(/untranslated_future_kind/);
  });

  it("contains no em dash or colon-led clause in any notification copy", () => {
    for (const { data } of supportedLocales) {
      const strings = collectStrings(data.notifications);
      expect(strings.length).toBeGreaterThan(0);
      for (const text of strings) {
        expect(text).not.toContain("\u2014");
        expect(text).not.toContain(":");
      }
    }
  });
});
