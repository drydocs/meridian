import { describe, expect, it } from "vitest";
import { YEAR_MILLISECONDS } from "./accrual";
import { Decimal } from "./decimal";
import { RateTrendError, trailingRateTrend } from "./rate-trend";

const SCALE = 18;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** Exact decimal literals, so every golden value can be checked by hand. */
function series(...values: string[]): Decimal[] {
  return values.map((value) => Decimal.fromString(value, SCALE));
}

describe("trailingRateTrend", () => {
  it("reports mean and positive slope for a rising series", () => {
    // Mean of 0.04..0.07 is 0.055; the series rises exactly 0.01 per day.
    const trend = trailingRateTrend(
      series("0.04", "0.05", "0.06", "0.07"),
      4,
      DAY_MS
    );

    expect(trend.mean.toString()).toBe("0.055000000000000000");
    expect(trend.slopePerInterval.toString()).toBe("0.010000000000000000");
    // 0.01/day annualised on the 365-day basis is 3.65/year.
    expect(trend.slopeAnnualised.toString()).toBe("3.650000000000000000");
    expect(trend.window).toBe(4);
  });

  it("reports a negative slope for a falling series", () => {
    const trend = trailingRateTrend(
      series("0.07", "0.06", "0.05", "0.04"),
      4,
      DAY_MS
    );

    expect(trend.mean.toString()).toBe("0.055000000000000000");
    expect(trend.slopePerInterval.toString()).toBe("-0.010000000000000000");
    expect(trend.slopeAnnualised.toString()).toBe("-3.650000000000000000");
  });

  it("returns a slope of exactly zero for a flat series", () => {
    const trend = trailingRateTrend(
      series("0.05", "0.05", "0.05", "0.05"),
      4,
      DAY_MS
    );

    expect(trend.mean.toString()).toBe("0.050000000000000000");
    expect(trend.slopePerInterval.isZero()).toBe(true);
    expect(trend.slopeAnnualised.isZero()).toBe(true);
  });

  it("uses only the trailing window, ignoring older samples", () => {
    const trend = trailingRateTrend(
      series("0.99", "0.01", "0.04", "0.05", "0.06", "0.07"),
      4,
      DAY_MS
    );

    expect(trend.mean.toString()).toBe("0.055000000000000000");
    expect(trend.slopePerInterval.toString()).toBe("0.010000000000000000");
  });

  it("is least-squares, not first-vs-last, so one noisy endpoint is damped", () => {
    // First-vs-last would give (0.09 - 0.05) / 3 = 0.01333... per day.
    // Least squares: numerator 0.06, denominator 5, slope exactly 0.012.
    const trend = trailingRateTrend(
      series("0.05", "0.05", "0.05", "0.09"),
      4,
      DAY_MS
    );

    expect(trend.slopePerInterval.toString()).toBe("0.012000000000000000");
  });

  it("annualises with the engine's 365-day-year convention", () => {
    // The convention itself: accrual's YEAR_MILLISECONDS is 365 days.
    expect(YEAR_MILLISECONDS).toBe(365n * BigInt(DAY_MS));

    // Hourly samples rising 0.01/hour annualise by 365 * 24 = 8760.
    const hourly = trailingRateTrend(
      series("0.04", "0.05", "0.06", "0.07"),
      4,
      HOUR_MS
    );
    expect(hourly.slopeAnnualised.toString()).toBe("87.600000000000000000");

    // An interval that does not divide the year is not truncated:
    // 0.01 per 7 hours * (8760 / 7) samples/year = 12.5142857.../year.
    const sevenHourly = trailingRateTrend(
      series("0.04", "0.05", "0.06", "0.07"),
      4,
      7 * HOUR_MS
    );
    expect(sevenHourly.slopeAnnualised.toFixed(6)).toBe("12.514286");
  });

  it("throws a typed error when the series is shorter than the window", () => {
    let caught: unknown;
    try {
      trailingRateTrend(series("0.04", "0.05", "0.06"), 4, DAY_MS);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(RateTrendError);
    expect((caught as RateTrendError).code).toBe("series-too-short");
  });

  it("throws typed errors for an invalid window or interval", () => {
    const rates = series("0.04", "0.05", "0.06", "0.07");

    expect(() => trailingRateTrend(rates, 1, DAY_MS)).toThrowError(
      expect.objectContaining({ code: "invalid-window" })
    );
    expect(() => trailingRateTrend(rates, 2.5, DAY_MS)).toThrowError(
      expect.objectContaining({ code: "invalid-window" })
    );
    expect(() => trailingRateTrend(rates, 4, 0)).toThrowError(
      expect.objectContaining({ code: "invalid-interval" })
    );
    expect(() => trailingRateTrend(rates, 4, -DAY_MS)).toThrowError(
      expect.objectContaining({ code: "invalid-interval" })
    );
  });
});
