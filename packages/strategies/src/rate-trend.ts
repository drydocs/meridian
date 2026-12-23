// Trailing rate-trend metric per market (#1780).
//
// A market's rate level alone does not say where the rate is heading, so
// this reports the level and the direction over the same trailing window:
// the arithmetic mean of the last `window` rates and the least-squares
// slope through them. Least squares is used instead of a first-to-last
// difference so one noisy endpoint cannot decide the direction.
//
// Conventions:
// - The input is the `TimeSeries` the historical loader produces for a
//   rate stream, so the nominal cadence (`intervalMs`) is known and the
//   slope can be annualised without a separate periods-per-year argument.
// - The slope is fitted against elapsed periods, not point index, so a
//   gap of several intervals in the window stretches the x-axis instead
//   of silently compressing it.
// - Annualisation matches the engine's existing annual-rate convention:
//   a 365-day year (`YEAR_MILLISECONDS` in ./accrual), scaled linearly
//   (arithmetic, no compounding), as in `calmarRatio`.
// - Arithmetic is exact bigint rational arithmetic, rounded once, half
//   away from zero, at scale 18 or the series scale when that is wider
//   (the risk-metrics convention), so a small per-period slope is not
//   rounded to zero before it is annualised.
// - The function is pure and deterministic: it reads the frozen series
//   and returns fresh `Decimal`s.

import { YEAR_MILLISECONDS } from "./accrual";
import { Decimal } from "./decimal";
import type { TimeSeries } from "./time-series";

/** Scale used for trend arithmetic, matching ./risk-metrics. */
const TREND_SCALE = 18;

export type RateTrendErrorCode = "insufficient-series" | "invalid-window";

/**
 * Typed error for a trend that cannot be computed, carrying a stable
 * machine code plus the window and series length that caused it.
 */
export class RateTrendError extends Error {
  readonly code: RateTrendErrorCode;
  readonly window: number;
  readonly seriesLength: number;

  constructor(
    code: RateTrendErrorCode,
    message: string,
    details: { window: number; seriesLength: number }
  ) {
    super(message);
    this.name = "RateTrendError";
    this.code = code;
    this.window = details.window;
    this.seriesLength = details.seriesLength;
    // Keeps `instanceof` working when the class is down-levelled by a bundler.
    Object.setPrototypeOf(this, RateTrendError.prototype);
  }
}

export function isRateTrendError(error: unknown): error is RateTrendError {
  return error instanceof RateTrendError;
}

/** Level and direction of a rate over one trailing window. */
export interface RateTrend {
  /** Number of trailing points the trend was computed over. */
  readonly window: number;
  /** Arithmetic mean of the rates in the window. */
  readonly mean: Decimal;
  /** Least-squares slope per recording period (`series.intervalMs`). */
  readonly slopePerPeriod: Decimal;
  /**
   * Slope annualised on the engine's 365-day year, in rate points per
   * year. Positive means the rate is rising, negative falling, and a
   * flat series gives exactly zero.
   */
  readonly annualizedSlope: Decimal;
  /** Timestamp of the first point in the window, epoch milliseconds. */
  readonly startTimestampMs: number;
  /** Timestamp of the last point in the window, epoch milliseconds. */
  readonly endTimestampMs: number;
}

/**
 * Trailing mean and least-squares slope of a rate series over its last
 * `window` points.
 *
 * @throws RateTrendError with code `"invalid-window"` when `window` is
 * not a safe integer of at least 2 (one point has no slope), and with
 * code `"insufficient-series"` when the series holds fewer points than
 * the window.
 */
export function trailingRateTrend(
  series: TimeSeries,
  window: number
): RateTrend {
  if (!Number.isSafeInteger(window) || window < 2) {
    throw new RateTrendError(
      "invalid-window",
      `window must be a safe integer of at least 2, received ${window}`,
      { window, seriesLength: series.size }
    );
  }
  if (series.size < window) {
    throw new RateTrendError(
      "insufficient-series",
      `rate series has ${series.size} point(s), fewer than the trailing window of ${window}`,
      { window, seriesLength: series.size }
    );
  }

  const points = series.points.slice(series.size - window);
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const scale = Math.max(TREND_SCALE, series.scale);
  const scaleUp = 10n ** BigInt(scale - series.scale);

  // Least squares over x = elapsed milliseconds since the window start,
  // so the fitted slope is per millisecond and is scaled to a period and
  // to a year below:
  // slope = (n * sum(x*y) - sum(x) * sum(y)) / (n * sum(x^2) - sum(x)^2),
  // with y in raw units at the series scale.
  const count = BigInt(points.length);
  let sumX = 0n;
  let sumY = 0n;
  let sumXY = 0n;
  let sumXX = 0n;
  for (const point of points) {
    const x = BigInt(point.timestampMs - first.timestampMs);
    const y = point.value.raw;
    sumX += x;
    sumY += y;
    sumXY += x * y;
    sumXX += x * x;
  }
  const slopeNumerator = count * sumXY - sumX * sumY;
  const slopeDenominator = count * sumXX - sumX * sumX;

  return {
    window,
    mean: new Decimal(divideHalfAway(sumY * scaleUp, count), scale),
    slopePerPeriod: new Decimal(
      divideHalfAway(
        slopeNumerator * scaleUp * BigInt(series.intervalMs),
        slopeDenominator
      ),
      scale
    ),
    // Annualised straight from the exact rational slope, so the
    // per-period rounding above cannot erase a small trend:
    // slope per millisecond * YEAR_MILLISECONDS.
    annualizedSlope: new Decimal(
      divideHalfAway(
        slopeNumerator * scaleUp * YEAR_MILLISECONDS,
        slopeDenominator
      ),
      scale
    ),
    startTimestampMs: first.timestampMs,
    endTimestampMs: last.timestampMs,
  };
}

/** Integer division rounding halves away from zero. Denominator > 0. */
function divideHalfAway(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder === 0n) return quotient;
  const absRemainder = remainder < 0n ? -remainder : remainder;
  if (absRemainder * 2n < denominator) return quotient;
  return numerator < 0n ? quotient - 1n : quotient + 1n;
}
