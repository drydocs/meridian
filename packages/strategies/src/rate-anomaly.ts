// Rate anomaly detector (#1777).
//
// Detects abnormal moves in a rate series and reports them with the step and
// the window that triggered them.
//
// Two independent rules are supported:
//
// - Step rule: fires when the absolute change between two consecutive points
//   exceeds `maxStep`. The change is expressed as a plain JS number (the
//   difference between the two floating-point representations of the Decimal
//   values) so callers can configure thresholds in the same unit as the rates.
//
// - Z-score rule: fires when a point's value lies more than `zThreshold`
//   standard deviations from the trailing mean computed over the preceding
//   `window` points (not including the current point). A series shorter than
//   `window` accumulates as many prior points as it has. Zero variance in the
//   window is handled without dividing by zero: if the population standard
//   deviation is zero the z-score is defined as zero, so a point that equals
//   the flat window never fires.
//
// Both rules are pure and deterministic: for the same input they always
// produce the same output. No network access, no randomness, no side effects.

import type { TimeSeries } from "./time-series";

/** Which rule caused an anomaly to be reported. */
export type AnomalyRule = "step" | "z-score";

/** A single reported anomaly in a rate series. */
export interface RateAnomaly {
  /** Epoch milliseconds of the anomalous point. */
  readonly timestampMs: number;
  /** The raw value at this point, as a JS number. */
  readonly value: number;
  /**
   * Change from the previous point for `"step"` anomalies, or from the
   * trailing mean for `"z-score"` anomalies. Always a signed number.
   */
  readonly change: number;
  /** The rule that fired. */
  readonly rule: AnomalyRule;
}

/** Configuration for the step rule. */
export interface StepRuleConfig {
  /**
   * Maximum allowed absolute change between two consecutive points.
   * A change strictly greater than this fires the rule.
   */
  readonly maxStep: number;
}

/** Configuration for the z-score rule. */
export interface ZScoreRuleConfig {
  /**
   * Number of trailing points that form the reference window for mean and
   * standard deviation. Must be a positive safe integer >= 2 (a window of
   * one has no variance, so no meaningful z-score).
   */
  readonly window: number;
  /**
   * Threshold in standard deviations. A point whose absolute z-score is
   * strictly greater than this fires the rule.
   */
  readonly zThreshold: number;
}

/** Options for {@link detectRateAnomalies}. */
export interface RateAnomalyConfig {
  /**
   * Step-rule configuration. Omit or set to `null` to disable the step rule.
   */
  readonly step?: StepRuleConfig | null;
  /**
   * Z-score rule configuration. Omit or set to `null` to disable the z-score
   * rule.
   */
  readonly zScore?: ZScoreRuleConfig | null;
}

/**
 * Detects abnormal moves in a rate `series` and returns every point that
 * breaches the configured rules.
 *
 * Both rules may fire for the same point; in that case two separate
 * {@link RateAnomaly} objects are returned, one per rule, in step-then-z-score
 * order.
 *
 * @throws RangeError when `step.maxStep` is not a finite non-negative number,
 * `zScore.window` is not a safe integer >= 2, or `zScore.zThreshold` is not
 * a finite non-negative number.
 */
export function detectRateAnomalies(
  series: TimeSeries,
  config: RateAnomalyConfig
): RateAnomaly[] {
  if (config.step != null) {
    validateStepConfig(config.step);
  }
  if (config.zScore != null) {
    validateZScoreConfig(config.zScore);
  }

  const points = series.points;
  if (points.length === 0) return [];

  const values = points.map((p) => toNumber(p));
  const anomalies: RateAnomaly[] = [];

  for (let i = 0; i < points.length; i++) {
    const point = points[i]!;
    const v = values[i]!;

    // --- Step rule ---
    if (config.step != null && i > 0) {
      const prev = values[i - 1]!;
      const change = v - prev;
      if (Math.abs(change) > config.step.maxStep) {
        anomalies.push({
          timestampMs: point.timestampMs,
          value: v,
          change,
          rule: "step",
        });
      }
    }

    // --- Z-score rule ---
    if (config.zScore != null && i > 0) {
      const { window: w, zThreshold } = config.zScore;
      const start = Math.max(0, i - w);
      const windowValues = values.slice(start, i);

      const mean = windowMean(windowValues);
      const std = windowStdDev(windowValues, mean);
      const change = v - mean;

      // Near-zero variance: z-score is defined as zero, never fires.
      // The threshold 1e-14 handles floating-point rounding artifacts that
      // arise when converting Decimal values to JS numbers, while remaining
      // well below any physically meaningful rate volatility.
      const zScore = std < 1e-14 ? 0 : change / std;

      if (Math.abs(zScore) > zThreshold) {
        anomalies.push({
          timestampMs: point.timestampMs,
          value: v,
          change,
          rule: "z-score",
        });
      }
    }
  }

  return anomalies;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function validateStepConfig(cfg: StepRuleConfig): void {
  if (!Number.isFinite(cfg.maxStep) || cfg.maxStep < 0) {
    throw new RangeError(
      `step.maxStep must be a finite non-negative number, received ${cfg.maxStep}`
    );
  }
}

function validateZScoreConfig(cfg: ZScoreRuleConfig): void {
  if (!Number.isSafeInteger(cfg.window) || cfg.window < 2) {
    throw new RangeError(
      `zScore.window must be a safe integer >= 2, received ${cfg.window}`
    );
  }
  if (!Number.isFinite(cfg.zThreshold) || cfg.zThreshold < 0) {
    throw new RangeError(
      `zScore.zThreshold must be a finite non-negative number, received ${cfg.zThreshold}`
    );
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Converts a TimeSeries point value to a plain JS number. */
function toNumber(point: { value: { raw: bigint; scale: number } }): number {
  return Number(point.value.raw) / Math.pow(10, point.value.scale);
}

/** Arithmetic mean of a non-empty array of numbers. */
function windowMean(values: readonly number[]): number {
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

/**
 * Population standard deviation of `values` given a pre-computed `mean`.
 * Returns 0 for an empty array or when every value equals the mean (zero
 * variance), so callers never divide by zero.
 */
function windowStdDev(values: readonly number[], mean: number): number {
  if (values.length === 0) return 0;
  let sumSq = 0;
  for (const v of values) {
    const d = v - mean;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / values.length);
}
