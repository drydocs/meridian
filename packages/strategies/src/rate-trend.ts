import { YEAR_MILLISECONDS } from "./accrual";
import { Decimal } from "./decimal";

/**
 * Trailing rate-trend metric per market (#1780).
 *
 * The engine reports the level of a rate but not its direction, so a high
 * rate that is falling looks the same as a lower rate that is rising. This
 * metric reports both over a trailing window: the mean level, and the
 * least-squares slope (direction and strength). Least squares is used rather
 * than first-vs-last so a single noisy endpoint cannot flip the sign.
 *
 * Conventions:
 * - Pure and deterministic: same series, window, and interval, same result.
 *   No clock, no I/O, no floating-point step; arithmetic is `Decimal` at
 *   scale 18 (or the widest input scale when larger), matching risk-metrics.
 * - Only the last `window` samples are used; older samples are ignored.
 * - The slope is annualised with the engine's existing convention for annual
 *   rates, a 365-day year (`YEAR_MILLISECONDS` in accrual.ts): the per-sample
 *   slope is scaled by `YEAR_MILLISECONDS / intervalMs`, arithmetically, with
 *   no compounding — the same linear basis accrual applies to annual rates.
 * - A flat series returns a slope of exactly zero.
 */

/** Scale used for trend arithmetic, matching risk-metrics. */
const TREND_SCALE = 18;

export type RateTrendErrorCode =
  "series-too-short" | "invalid-window" | "invalid-interval";

/** Error thrown for every rejected trend request, carrying a stable code. */
export class RateTrendError extends Error {
  readonly code: RateTrendErrorCode;

  constructor(code: RateTrendErrorCode, message: string) {
    super(message);
    this.name = "RateTrendError";
    this.code = code;
    // Keeps `instanceof` working when the class is down-levelled by a bundler.
    Object.setPrototypeOf(this, RateTrendError.prototype);
  }
}

export interface RateTrend {
  /** Mean rate over the trailing window. */
  readonly mean: Decimal;
  /** Least-squares slope per sample interval, before annualisation. */
  readonly slopePerInterval: Decimal;
  /**
   * Slope annualised on the engine's 365-day-year basis: the rate change per
   * year if the trailing trend continued linearly. Positive is rising,
   * negative is falling, zero is flat.
   */
  readonly slopeAnnualised: Decimal;
  /** Number of samples in the window the metric was computed over. */
  readonly window: number;
}

/**
 * Computes the trailing mean and least-squares slope of `series` over its
 * last `window` samples, sampled every `intervalMs` milliseconds.
 *
 * Throws {@link RateTrendError} with code `"series-too-short"` when the
 * series holds fewer than `window` samples, `"invalid-window"` when
 * `window` is not an integer of at least 2 (one sample has no slope), and
 * `"invalid-interval"` when `intervalMs` is not a positive safe integer.
 */
export function trailingRateTrend(
  series: readonly Decimal[],
  window: number,
  intervalMs: number
): RateTrend {
  if (!Number.isSafeInteger(window) || window < 2) {
    throw new RateTrendError(
      "invalid-window",
      `window must be an integer of at least 2, received ${window}`
    );
  }
  if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) {
    throw new RateTrendError(
      "invalid-interval",
      `intervalMs must be a positive safe integer, received ${intervalMs}`
    );
  }
  if (series.length < window) {
    throw new RateTrendError(
      "series-too-short",
      `series has ${series.length} sample(s), fewer than the window of ${window}`
    );
  }

  const scale = Math.max(TREND_SCALE, ...series.map((value) => value.scale));
  const samples = series
    .slice(series.length - window)
    .map((value) => value.rescale(scale));

  const count = Decimal.fromBigInt(BigInt(window), 0);
  let sum = Decimal.zero(scale);
  for (const value of samples) {
    sum = sum.add(value);
  }
  const mean = sum.div(count);

  // Least-squares slope over x = 0..window-1:
  //   slope = sum((x - xMean) * (y - yMean)) / sum((x - xMean)^2)
  // The denominator is positive for window >= 2, so no zero-division guard
  // is needed beyond the window check above.
  const xMean = Decimal.fromBigInt(BigInt(window - 1), 0)
    .rescale(scale)
    .div(Decimal.fromBigInt(2n, 0));
  let numerator = Decimal.zero(scale);
  let denominator = Decimal.zero(scale);
  for (let x = 0; x < window; x++) {
    const dx = Decimal.fromBigInt(BigInt(x), 0).sub(xMean);
    numerator = numerator.add(dx.mul(samples[x]!.sub(mean)));
    denominator = denominator.add(dx.mul(dx));
  }
  const slopePerInterval = numerator.div(denominator);

  // Annualise on the 365-day basis: samples per year = YEAR / interval.
  const samplesPerYear = Decimal.fromBigInt(YEAR_MILLISECONDS, 0)
    .rescale(scale)
    .div(Decimal.fromBigInt(BigInt(intervalMs), 0));
  const slopeAnnualised = slopePerInterval.mul(samplesPerYear);

  return { mean, slopePerInterval, slopeAnnualised, window };
}
