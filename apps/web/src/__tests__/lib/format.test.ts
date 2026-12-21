import { describe, it, expect } from "vitest";
import {
  formatAmount,
  formatCompactAmount,
  formatApy,
  formatDate,
  formatDateTime,
  formatDuration,
  formatMoneyInput,
  formatNumber,
  INVALID_DATE_FALLBACK,
  parseMoneyInput,
  assetForVault,
} from "../../lib/format";

// Intl uses non-breaking / narrow non-breaking spaces in fr-FR output.
const normalize = (s: string) =>
  s.replace(new RegExp("[\\u00a0\\u202f]", "g"), " ");

describe("formatAmount", () => {
  it("formats a typical USDC amount in en-US", () => {
    expect(formatAmount(1234.56, "en", "USDC")).toBe("$1,234.56");
  });

  it("formats a typical EURC amount in en-US", () => {
    expect(formatAmount(1234.56, "en", "EURC")).toBe("€1,234.56");
  });

  it("formats zero with two decimals for USDC", () => {
    expect(formatAmount(0, "en", "USDC")).toBe("$0.00");
  });

  it("formats zero with two decimals for EURC", () => {
    expect(formatAmount(0, "en", "EURC")).toBe("€0.00");
  });

  it("pads whole numbers to two decimals", () => {
    expect(formatAmount(5, "en", "USDC")).toBe("$5.00");
    expect(formatAmount(5, "en", "EURC")).toBe("€5.00");
  });

  it("rounds fractional values to two decimals", () => {
    expect(formatAmount(0.005, "en", "USDC")).toBe("$0.01");
    expect(formatAmount(1.234, "en", "USDC")).toBe("$1.23");
    expect(formatAmount(0.1 + 0.2, "en", "USDC")).toBe("$0.30");
  });

  it("formats large values with grouping separators", () => {
    expect(formatAmount(1_000_000, "en", "USDC")).toBe("$1,000,000.00");
    expect(formatAmount(123_456_789.99, "en", "USDC")).toBe("$123,456,789.99");
    expect(formatAmount(1_000_000, "en", "EURC")).toBe("€1,000,000.00");
  });

  it("formats negative values", () => {
    expect(formatAmount(-42.5, "en", "USDC")).toBe("-$42.50");
    expect(formatAmount(-42.5, "en", "EURC")).toBe("-€42.50");
  });

  it("uses French formatting for the fr locale with USDC", () => {
    const out = normalize(formatAmount(1234.56, "fr", "USDC"));
    expect(out).toContain("1 234,56");
    expect(out).toContain("$");
  });

  it("uses French formatting for the fr locale with EURC", () => {
    const out = normalize(formatAmount(1234.56, "fr", "EURC"));
    expect(out).toContain("1 234,56");
    expect(out).toContain("€");
  });

  it("falls back to en-US formatting for unknown locales", () => {
    expect(formatAmount(1234.56, "de", "USDC")).toBe("$1,234.56");
    expect(formatAmount(1234.56, "", "USDC")).toBe("$1,234.56");
  });

  it("falls back to USD for unknown assets", () => {
    // @ts-expect-error testing fallback
    expect(formatAmount(1234.56, "en", "UNKNOWN")).toBe("$1,234.56");
  });
});

describe("formatCompactAmount", () => {
  it("formats compact USDC values in en-US", () => {
    expect(formatCompactAmount(1_200, "en", "USDC")).toBe("$1.2K");
    expect(formatCompactAmount(1_200_000, "en", "USDC")).toBe("$1.2M");
  });

  it("formats compact EURC values in en-US", () => {
    expect(formatCompactAmount(1_200, "en", "EURC")).toBe("€1.2K");
    expect(formatCompactAmount(1_200_000, "en", "EURC")).toBe("€1.2M");
  });

  it("formats compact values in fr-FR", () => {
    const out = normalize(formatCompactAmount(12_300, "fr", "USDC"));
    expect(out).toContain("12 k");
    expect(out).toContain("$");

    const outEur = normalize(formatCompactAmount(12_300, "fr", "EURC"));
    expect(outEur).toContain("12 k");
    expect(outEur).toContain("€");
  });

  it("falls back to USD for unknown assets", () => {
    // @ts-expect-error testing fallback
    expect(formatCompactAmount(1_200, "en", "UNKNOWN")).toBe("$1.2K");
  });
});

describe("assetForVault", () => {
  it("returns the asset for a known vault id", () => {
    const vaults = [
      { id: "vault-1", asset: "USDC" },
      { id: "vault-2", asset: "EURC" },
    ];
    expect(assetForVault(vaults, "vault-1")).toBe("USDC");
    expect(assetForVault(vaults, "vault-2")).toBe("EURC");
  });

  it("returns USDC as fallback for unknown vault id", () => {
    const vaults = [{ id: "vault-1", asset: "USDC" }];
    expect(assetForVault(vaults, "unknown")).toBe("USDC");
  });

  it("returns USDC as fallback for undefined vaults", () => {
    expect(assetForVault(undefined, "any")).toBe("USDC");
  });

  it("returns USDC as fallback for empty vaults array", () => {
    expect(assetForVault([], "any")).toBe("USDC");
  });
});

describe("formatDate", () => {
  it("formats a date in en-US", () => {
    expect(formatDate("2026-11-20T15:30:00Z", "en")).toBe("Nov 20, 2026");
  });

  it("formats a date in fr-FR", () => {
    const out = normalize(formatDate("2026-11-20T15:30:00Z", "fr"));
    expect(out).toContain("20");
    expect(out).toContain("nov");
    expect(out).toContain("2026");
  });

  it("honours option overrides (chart tick style)", () => {
    expect(
      formatDate("2026-11-20T15:30:00Z", "en", {
        month: "short",
        day: "numeric",
      })
    ).toBe("Nov 20");
  });

  it("accepts epoch milliseconds and Date objects", () => {
    const ms = Date.UTC(2026, 0, 5);
    expect(formatDate(ms, "en")).toBe("Jan 5, 2026");
    expect(formatDate(new Date(ms), "en")).toBe("Jan 5, 2026");
  });

  it("returns the fallback for invalid input", () => {
    expect(formatDate("not-a-date", "en")).toBe(INVALID_DATE_FALLBACK);
    expect(formatDate(NaN, "fr")).toBe(INVALID_DATE_FALLBACK);
    expect(formatDate("", "en")).toBe(INVALID_DATE_FALLBACK);
  });
});

describe("formatDateTime", () => {
  it("includes the clock time in en-US", () => {
    const out = formatDateTime("2026-11-20T15:30:00Z", "en");
    expect(out).toContain("Nov 20, 2026");
    // Exact clock text depends on the test runner's timezone; the time
    // part just has to be present and not "Invalid Date".
    expect(out).toMatch(/\d{1,2}:\d{2}/);
  });

  it("handles midnight without dropping the time", () => {
    const out = formatDateTime("2026-11-20T00:00:00", "en");
    expect(out).toContain("Nov 20, 2026");
    expect(out).toMatch(/\d{1,2}:\d{2}/);
    expect(out).not.toContain("Invalid");
  });

  it("formats in fr-FR", () => {
    const out = normalize(formatDateTime("2026-11-20T15:30:00Z", "fr"));
    expect(out).toContain("2026");
    expect(out).toMatch(/\d{1,2}:\d{2}/);
  });

  it("returns the fallback for invalid input", () => {
    expect(formatDateTime("garbage", "en")).toBe(INVALID_DATE_FALLBACK);
  });
});

describe("formatDuration", () => {
  it("returns the fallback for non-finite input", () => {
    expect(formatDuration(Number.NaN)).toBe(INVALID_DATE_FALLBACK);
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe(
      INVALID_DATE_FALLBACK
    );
    expect(formatDuration(Number.NEGATIVE_INFINITY)).toBe(
      INVALID_DATE_FALLBACK
    );
  });

  it("shows whole minutes under an hour", () => {
    expect(formatDuration(5 * 60_000)).toBe("5m");
    expect(formatDuration(59 * 60_000)).toBe("59m");
  });

  it("handles sub-minute durations", () => {
    expect(formatDuration(10_000)).toBe("0m");
    expect(formatDuration(45_000)).toBe("1m");
  });

  it("shows whole hours under a day", () => {
    expect(formatDuration(60 * 60_000)).toBe("1h");
    expect(formatDuration(3 * 60 * 60_000)).toBe("3h");
    expect(formatDuration(23 * 60 * 60_000)).toBe("23h");
  });

  it("shows whole days at a day or more", () => {
    expect(formatDuration(24 * 60 * 60_000)).toBe("1d");
    expect(formatDuration(65 * 60 * 60_000)).toBe("3d");
  });
});

describe("parseMoneyInput", () => {
  it("keeps whole numbers canonical in English", () => {
    expect(parseMoneyInput("1234", "en")).toBe("1234");
  });

  it("canonicalizes an English decimal and grouped paste", () => {
    expect(parseMoneyInput("1,234.5678901", "en")).toBe("1234.5678901");
  });

  it("canonicalizes French comma decimals and grouped paste", () => {
    expect(parseMoneyInput("1 234,56", "fr")).toBe("1234.56");
    expect(parseMoneyInput("1.234,56", "fr")).toBe("1234.56");
  });

  it("accepts a standard dot as a French decimal separator", () => {
    expect(parseMoneyInput("1.5", "fr")).toBe("1.5");
  });

  it("rejects ambiguous, invalid, and over-precision input", () => {
    expect(parseMoneyInput("1,23", "en")).toBeNull();
    expect(parseMoneyInput("1 23,45", "fr")).toBeNull();
    expect(parseMoneyInput("1.12345678", "en")).toBeNull();
    expect(parseMoneyInput("1,", "fr")).toBeNull();
  });
});

describe("locale-aware numeric formatting", () => {
  it("formats canonical input values for the active locale", () => {
    expect(formatMoneyInput("1234.56", "en")).toBe("1234.56");
    expect(formatMoneyInput("1234.56", "fr")).toBe("1234,56");
  });

  it("formats APY, compact TVL, and share values by locale", () => {
    expect(formatApy(5.25, "fr")).toBe("5,25");
    expect(normalize(formatCompactAmount(12_300, "fr", "USDC"))).toContain("12 k");
    expect(
      normalize(formatNumber(1234.5, "fr", { maximumFractionDigits: 2 }))
    ).toBe("1 234,5");
  });
});