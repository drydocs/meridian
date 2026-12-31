import { describe, expect, it } from "vitest";
import { YEAR_MILLISECONDS } from "./accrual";
import { Decimal } from "./decimal";
import {
  isRateTrendError,
  RateTrendError,
  trailingRateTrend,
} from "./rate-trend";
import { TimeSeries } from "./time-series";

const DAY_MS = 24 * 60 * 60 * 1000;

function rateSeries(
  rates: readonly string[],
  options: {
    intervalMs?: number;
    scale?: number;
    gaps?: readonly number[];
  } = {}
): TimeSeries {
  const intervalMs = options.intervalMs ?? DAY_MS;
  const scale = options.scale ?? 7;
  let timestampMs = 0;
  const entries = rates.map((rate, index) => {
    if (index > 0) {
      timestampMs += (options.gaps?.[index - 1] ?? 1) * intervalMs;
    }
    return {
      timestampMs,
      value: Decimal.fromString(rate, scale),
    };
  });
  return TimeSeries.from(entries, { intervalMs, scale });
}

describe("trailingRateTrend", () => {
  it("returns the trailing mean and slope for a rising series", () => {
    const trend = trailingRateTrend(
      rateSeries(["0.04", "0.05", "0.06", "0.07"]),
      4
    );

    expect(trend.window).toBe(4);
    expect(trend.mean.toString()).toBe("0.055000000000000000");
    expect(trend.slopePerPeriod.toString()).toBe("0.010000000000000000");
    expect(trend.annualizedSlope.isPositive()).toBe(true);
    expect(trend.startTimestampMs).toBe(0);
    expect(trend.endTimestampMs).toBe(3 * DAY_MS);
  });

  it("returns a negative slope for a falling series", () => {
    const trend = trailingRateTrend(
      rateSeries(["0.07", "0.06", "0.05", "0.04"]),
      4
    );

    expect(trend.mean.toString()).toBe("0.055000000000000000");
    expect(trend.slopePerPeriod.toString()).toBe("-0.010000000000000000");
    expect(trend.annualizedSlope.isNegative()).toBe(true);
  });

  it("returns a slope of exactly zero for a flat series", () => {
    const trend = trailingRateTrend(
      rateSeries(["0.0525", "0.0525", "0.0525"]),
      3
    );

    expect(trend.mean.toString()).toBe("0.052500000000000000");
    expect(trend.slopePerPeriod.isZero()).toBe(true);
    expect(trend.annualizedSlope.isZero()).toBe(true);
  });

  it("annualises on the engine's 365-day year", () => {
    // A daily series rising by 0.0001 per day: on the 365-day
    // YEAR_MILLISECONDS basis accrual uses, that is 0.0365 per year.
    // A 360-day or 252-day basis would give 0.036 or 0.0252 instead.
    expect(YEAR_MILLISECONDS).toBe(365n * BigInt(DAY_MS));

    const trend = trailingRateTrend(
      rateSeries(["0.0500", "0.0501", "0.0502", "0.0503"]),
      4
    );

    expect(trend.slopePerPeriod.toString()).toBe("0.000100000000000000");
    expect(trend.annualizedSlope.toString()).toBe("0.036500000000000000");
  });

  it("annualises a sub-daily cadence by periods per 365-day year", () => {
    const hourMs = 60 * 60 * 1000;
    const trend = trailingRateTrend(
      rateSeries(["0.05", "0.0501", "0.0502"], { intervalMs: hourMs }),
      3
    );

    // 0.0001 per hour * 24 * 365 hours per year.
    expect(trend.annualizedSlope.toString()).toBe("0.876000000000000000");
  });

  it("throws a typed error when the series is shorter than the window", () => {
    const series = rateSeries(["0.05", "0.06"]);

    let caught: unknown;
    try {
      trailingRateTrend(series, 3);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(RateTrendError);
    expect(isRateTrendError(caught)).toBe(true);
    expect(caught).toMatchObject({
      name: "RateTrendError",
      code: "insufficient-series",
      window: 3,
      seriesLength: 2,
    });
  });

  it("throws a typed error for a window below two points", () => {
    const series = rateSeries(["0.05", "0.06", "0.07"]);

    for (const window of [1, 0, -2, 1.5]) {
      expect(() => trailingRateTrend(series, window)).toThrow(RateTrendError);
      expect(() => trailingRateTrend(series, window)).toThrow(
        expect.objectContaining({ code: "invalid-window" })
      );
    }
  });

  it("uses only the trailing window, ignoring earlier points", () => {
    const trend = trailingRateTrend(
      rateSeries(["0.50", "0.04", "0.05", "0.06"]),
      3
    );

    expect(trend.mean.toString()).toBe("0.050000000000000000");
    expect(trend.slopePerPeriod.toString()).toBe("0.010000000000000000");
    expect(trend.startTimestampMs).toBe(DAY_MS);
  });

  it("fits the slope against elapsed time across a gap", () => {
    // The middle point is missing: 0.04 at day 0, 0.06 at day 2, so the
    // slope is 0.01 per day, not 0.02 per point.
    const trend = trailingRateTrend(
      rateSeries(["0.04", "0.06"], { gaps: [2] }),
      2
    );

    expect(trend.slopePerPeriod.toString()).toBe("0.010000000000000000");
    expect(trend.annualizedSlope.toString()).toBe("3.650000000000000000");
  });

  it("is pure and deterministic for the same input", () => {
    const series = rateSeries(["0.04", "0.055", "0.05", "0.07"]);
    const before = series.points.map((point) => point.value.toString());

    const first = trailingRateTrend(series, 4);
    const second = trailingRateTrend(series, 4);

    expect(second.mean.eq(first.mean)).toBe(true);
    expect(second.annualizedSlope.eq(first.annualizedSlope)).toBe(true);
    expect(series.points.map((point) => point.value.toString())).toEqual(
      before
    );
  });
});
