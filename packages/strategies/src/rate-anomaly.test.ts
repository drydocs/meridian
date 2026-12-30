import { describe, expect, it } from "vitest";
import { Decimal } from "./decimal";
import { detectRateAnomalies } from "./rate-anomaly";
import { TimeSeries } from "./time-series";

function rateSeries(rates: readonly string[]): TimeSeries {
  return TimeSeries.from(
    rates.map((rate, index) => ({
      timestampMs: index * 1_000,
      value: Decimal.fromString(rate),
    })),
    { intervalMs: 1_000 }
  );
}

describe("detectRateAnomalies", () => {
  it("flags a step that exceeds the limit, with timestamp, value and change", () => {
    const series = rateSeries(["0.05", "0.051", "0.09", "0.089"]);
    const anomalies = detectRateAnomalies(series, {
      stepLimit: Decimal.fromString("0.01"),
    });

    expect(anomalies).toHaveLength(1);
    expect(anomalies[0]).toMatchObject({
      index: 2,
      timestampMs: 2_000,
      rule: "step",
      window: null,
      zScore: null,
    });
    expect(anomalies[0]!.value.toString()).toBe("0.0900000");
    expect(anomalies[0]!.change.toString()).toBe("0.0390000");
  });

  it("does not flag a step exactly at the limit, but flags one past it", () => {
    const atLimit = rateSeries(["0.05", "0.06"]);
    expect(
      detectRateAnomalies(atLimit, { stepLimit: Decimal.fromString("0.01") })
    ).toEqual([]);

    const pastLimit = rateSeries(["0.05", "0.0600001"]);
    expect(
      detectRateAnomalies(pastLimit, {
        stepLimit: Decimal.fromString("0.01"),
      })
    ).toHaveLength(1);
  });

  it("flags a point beyond the z-score threshold of its trailing window", () => {
    // Trailing mean 0.05, population std about 0.001414, so 0.06 is a
    // z-score of about 7.07 against a threshold of 2.
    const series = rateSeries(["0.05", "0.052", "0.048", "0.05", "0.06"]);
    const anomalies = detectRateAnomalies(series, {
      window: 4,
      zScoreThreshold: Decimal.fromString("2"),
    });

    expect(anomalies).toHaveLength(1);
    expect(anomalies[0]).toMatchObject({
      index: 4,
      timestampMs: 4_000,
      rule: "z-score",
      window: 4,
    });
    expect(anomalies[0]!.value.toString()).toBe("0.0600000");
    expect(anomalies[0]!.change.toString()).toBe("0.0100000");
    expect(anomalies[0]!.zScore).toBeCloseTo(7.071, 3);
  });

  it("does not flag a point exactly at the z-score threshold", () => {
    // Trailing mean 0.01, population std 0.01: 0.03 is exactly 2 std away.
    const atThreshold = rateSeries(["0", "0.02", "0.03"]);
    expect(
      detectRateAnomalies(atThreshold, {
        window: 2,
        zScoreThreshold: Decimal.fromString("2"),
      })
    ).toEqual([]);

    const pastThreshold = rateSeries(["0", "0.02", "0.0300001"]);
    expect(
      detectRateAnomalies(pastThreshold, {
        window: 2,
        zScoreThreshold: Decimal.fromString("2"),
      })
    ).toHaveLength(1);
  });

  it("returns no z-score anomalies for a series shorter than the window", () => {
    const short = rateSeries(["0.05", "0.09", "0.01"]);
    expect(() =>
      detectRateAnomalies(short, {
        window: 5,
        zScoreThreshold: Decimal.fromString("1"),
      })
    ).not.toThrow();
    expect(
      detectRateAnomalies(short, {
        window: 5,
        zScoreThreshold: Decimal.fromString("1"),
      })
    ).toEqual([]);
    // Exactly `window` points still leaves no point with a full trailing
    // window before it.
    expect(
      detectRateAnomalies(rateSeries(["0.05", "0.052", "0.048", "0.09"]), {
        window: 4,
        zScoreThreshold: Decimal.fromString("1"),
      })
    ).toEqual([]);
  });

  it("never divides by zero on a flat series", () => {
    const flat = rateSeries(["0.05", "0.05", "0.05", "0.05", "0.05"]);
    expect(
      detectRateAnomalies(flat, {
        stepLimit: Decimal.fromString("0.01"),
        window: 3,
        zScoreThreshold: Decimal.fromString("1"),
      })
    ).toEqual([]);
  });

  it("lets the step rule catch a jump away from a flat window", () => {
    // Zero trailing variance: no z-score, but the step still fires.
    const series = rateSeries(["0.05", "0.05", "0.05", "0.09"]);
    const anomalies = detectRateAnomalies(series, {
      stepLimit: Decimal.fromString("0.01"),
      window: 3,
      zScoreThreshold: Decimal.fromString("1"),
    });

    expect(anomalies).toHaveLength(1);
    expect(anomalies[0]!.rule).toBe("step");
  });

  it("reports a point once per rule when both rules fire, step first", () => {
    const series = rateSeries(["0.05", "0.052", "0.048", "0.05", "0.09"]);
    const anomalies = detectRateAnomalies(series, {
      stepLimit: Decimal.fromString("0.01"),
      window: 4,
      zScoreThreshold: Decimal.fromString("2"),
    });

    expect(anomalies.map((a) => a.rule)).toEqual(["step", "z-score"]);
    expect(anomalies.every((a) => a.index === 4)).toBe(true);
  });

  it("is deterministic for the same input", () => {
    const series = rateSeries(["0.05", "0.052", "0.048", "0.05", "0.09"]);
    const config = {
      stepLimit: Decimal.fromString("0.01"),
      window: 4,
      zScoreThreshold: Decimal.fromString("2"),
    };
    const first = detectRateAnomalies(series, config);
    const second = detectRateAnomalies(series, config);
    expect(second).toEqual(first);
  });

  it("returns nothing for an empty or single-point series", () => {
    const config = { stepLimit: Decimal.fromString("0.01") };
    expect(detectRateAnomalies(rateSeries([]), config)).toEqual([]);
    expect(detectRateAnomalies(rateSeries(["0.05"]), config)).toEqual([]);
  });

  it("rejects an invalid configuration", () => {
    const series = rateSeries(["0.05", "0.06"]);
    expect(() => detectRateAnomalies(series, {})).toThrow(RangeError);
    expect(() =>
      detectRateAnomalies(series, { stepLimit: Decimal.zero() })
    ).toThrow(RangeError);
    expect(() => detectRateAnomalies(series, { window: 4 })).toThrow(
      RangeError
    );
    expect(() =>
      detectRateAnomalies(series, {
        zScoreThreshold: Decimal.fromString("2"),
      })
    ).toThrow(RangeError);
    expect(() =>
      detectRateAnomalies(series, {
        window: 1,
        zScoreThreshold: Decimal.fromString("2"),
      })
    ).toThrow(RangeError);
    expect(() =>
      detectRateAnomalies(series, {
        window: 4,
        zScoreThreshold: Decimal.zero(),
      })
    ).toThrow(RangeError);
  });
});
