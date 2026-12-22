// Abnormal rate-move detection (#1777).
//
// The historical loader supplies rate series, but nothing flagged a sudden
// change in a rate before a run. This detector reads the shared `TimeSeries`
// (see ./time-series) and reports the points that breach either of two rules:
//
// - Step: the change from the previous point exceeds `stepLimit` in absolute
//   value. This catches a jump or collapse in one step.
// - Z-score: the point lies more than `zScoreThreshold` population standard
//   deviations from the mean of the trailing `window` points before it.
//   This accounts for markets with different volatility, where a fixed step
//   would be too tight or too loose.
//
// Both comparisons are strict: a change exactly at the limit, or a point
// exactly at the threshold, does not fire. A point can fire both rules, in
// which case it is reported once per rule, step first. Results are in series
// order, so the same input always produces the same output.
//
// The trailing window excludes the point being tested, so a single abnormal
// point cannot inflate its own mean or variance and hide itself. A series
// with no point that has `window` predecessors returns no z-score anomalies
// and does not throw. A zero-variance window (a flat trailing series) has no
// defined z-score, so it never fires the z-score rule rather than dividing
// by zero; the step rule still catches a jump away from a flat series.
//
// The detector is pure and deterministic: no network, no clock, no randomness.
// Step comparison is exact `Decimal` arithmetic, and the z-score comparison
// is exact bigint arithmetic on the raw values, so no floating-point rounding
// decides whether a point on the boundary fires.

import { Decimal } from "./decimal";
import type { TimeSeries } from "./time-series";

/** Which rule flagged a point. */
export type RateAnomalyRule = "step" | "z-score";

export interface RateAnomalyConfig {
  /**
   * Largest allowed absolute change between consecutive points. A change
   * strictly greater than this fires the step rule. Omit to disable it.
   */
  readonly stepLimit?: Decimal;
  /**
   * Number of trailing points before the tested point that form the mean and
   * standard deviation for the z-score rule. Required with
   * `zScoreThreshold`; must be a safe integer of at least 2.
   */
  readonly window?: number;
  /**
   * Largest allowed distance from the trailing mean, in population standard
   * deviations. A point strictly farther than this fires the z-score rule.
   * Omit to disable it.
   */
  readonly zScoreThreshold?: Decimal;
}

/** One flagged point, with the step and the window that triggered it. */
export interface RateAnomaly {
  /** Index of the flagged point in `series.points`. */
  readonly index: number;
  /** Epoch milliseconds of the flagged point. */
  readonly timestampMs: number;
  /** The flagged value, at the series scale. */
  readonly value: Decimal;
  /** Signed change from the previous point, at the series scale. */
  readonly change: Decimal;
  /** The rule that fired. */
  readonly rule: RateAnomalyRule;
  /**
   * Trailing window size that triggered a z-score anomaly; `null` for a step
   * anomaly.
   */
  readonly window: number | null;
  /**
   * Signed z-score against the trailing window for a z-score anomaly,
   * reported for display; the firing decision itself is exact. `null` for a
   * step anomaly.
   */
  readonly zScore: number | null;
}

/**
 * Detects abnormal moves in a rate series.
 *
 * @throws RangeError when no rule is configured, `stepLimit` is not
 * positive, `window` is set without `zScoreThreshold` (or the reverse),
 * `window` is not a safe integer of at least 2, or `zScoreThreshold` is not
 * positive.
 */
export function detectRateAnomalies(
  series: TimeSeries,
  config: RateAnomalyConfig
): RateAnomaly[] {
  const { stepLimit, window, zScoreThreshold } = config;
  if (stepLimit === undefined && zScoreThreshold === undefined) {
    throw new RangeError(
      "detectRateAnomalies: configure stepLimit and/or zScoreThreshold"
    );
  }
  if (stepLimit !== undefined && !stepLimit.isPositive()) {
    throw new RangeError("detectRateAnomalies: stepLimit must be positive");
  }
  if ((window === undefined) !== (zScoreThreshold === undefined)) {
    throw new RangeError(
      "detectRateAnomalies: window and zScoreThreshold must be set together"
    );
  }
  if (window !== undefined && (!Number.isSafeInteger(window) || window < 2)) {
    throw new RangeError(
      "detectRateAnomalies: window must be a safe integer of at least 2"
    );
  }
  if (zScoreThreshold !== undefined && !zScoreThreshold.isPositive()) {
    throw new RangeError(
      "detectRateAnomalies: zScoreThreshold must be positive"
    );
  }

  const points = series.points;
  const anomalies: RateAnomaly[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const point = points[index]!;
    const change = point.value.sub(points[index - 1]!.value);

    if (stepLimit !== undefined && change.abs().gt(stepLimit)) {
      anomalies.push({
        index,
        timestampMs: point.timestampMs,
        value: point.value,
        change,
        rule: "step",
        window: null,
        zScore: null,
      });
    }

    if (
      window !== undefined &&
      zScoreThreshold !== undefined &&
      index >= window
    ) {
      const zScore = trailingZScore(points, index, window, zScoreThreshold);
      if (zScore !== null) {
        anomalies.push({
          index,
          timestampMs: point.timestampMs,
          value: point.value,
          change,
          rule: "z-score",
          window,
          zScore,
        });
      }
    }
  }
  return anomalies;
}

/**
 * Signed z-score of `points[index]` against the `window` points before it,
 * or `null` when the point does not breach `threshold` or the window has
 * zero variance.
 *
 * Every value in a `TimeSeries` shares one scale, so the comparison runs on
 * raw bigints. With `S` the window sum, `w` the window size, and `x` the
 * tested raw value: the deviation is `(w*x - S) / w` and the population
 * variance is `sum((w*xi - S)^2) / w^3`, so `|deviation| > k * std` is
 * exactly `w * (w*x - S)^2 > k^2 * sum((w*xi - S)^2)`, scaled by the
 * threshold's own scale to stay in integers.
 */
function trailingZScore(
  points: TimeSeries["points"],
  index: number,
  window: number,
  threshold: Decimal
): number | null {
  const w = BigInt(window);
  let sum = 0n;
  for (let i = index - window; i < index; i += 1) {
    sum += points[i]!.value.raw;
  }
  let squaredDeviations = 0n;
  for (let i = index - window; i < index; i += 1) {
    const deviation = w * points[i]!.value.raw - sum;
    squaredDeviations += deviation * deviation;
  }
  if (squaredDeviations === 0n) {
    // Flat trailing window: the z-score is undefined, never a breach.
    return null;
  }
  const deviation = w * points[index]!.value.raw - sum;
  const thresholdScale = 10n ** BigInt(threshold.scale);
  const left = w * deviation * deviation * thresholdScale * thresholdScale;
  const right = threshold.raw * threshold.raw * squaredDeviations;
  if (left <= right) {
    return null;
  }
  // Display value only; the decision above is exact.
  const mean = Number(sum) / window;
  const variance = Number(squaredDeviations) / window ** 3;
  return (Number(points[index]!.value.raw) - mean) / Math.sqrt(variance);
}
