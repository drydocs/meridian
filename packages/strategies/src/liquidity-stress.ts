import { FixedPointDecimal } from "./types";

/**
 * Liquidity stress: how large a position is relative to the depth of the
 * market it sits in.
 *
 * The ratio is `positionValue / marketLiquidity`, both in stroops of the same
 * reference asset, as a `FixedPointDecimal` (7 decimal places, truncated
 * toward zero like every `FixedPointDecimal` division). A ratio of `0.05`
 * means the position is 5% of the market's liquidity; `1` means it is as large
 * as the whole market.
 *
 * The metric is protocol-agnostic: it takes plain numbers from the market
 * model, never a protocol SDK.
 */

/** Typed level of a stress ratio against the configured cut-offs. */
export type LiquidityStressLevel = "low" | "elevated" | "high";

/**
 * Cut-offs between levels, as ratios. A ratio below `elevated` is `low`; at or
 * above `elevated` but below `high` it is `elevated`; at or above `high` it is
 * `high`. Each cut-off belongs to the higher level.
 */
export interface LiquidityStressThresholds {
  readonly elevated: FixedPointDecimal;
  readonly high: FixedPointDecimal;
}

/**
 * Default cut-offs: a position under 5% of the market's liquidity is `low`,
 * 5% up to 20% is `elevated`, and 20% or more is `high`.
 */
export const DEFAULT_LIQUIDITY_STRESS_THRESHOLDS: LiquidityStressThresholds =
  Object.freeze({
    elevated: FixedPointDecimal.fromString("0.05"),
    high: FixedPointDecimal.fromString("0.2"),
  });

export interface LiquidityStress {
  /** `positionValue / marketLiquidity`, 0 or higher. */
  readonly ratio: FixedPointDecimal;
  readonly level: LiquidityStressLevel;
}

/** Why a liquidity stress input was rejected. */
export type LiquidityStressErrorCode =
  "non-positive-liquidity" | "negative-position" | "invalid-thresholds";

/** Typed error for inputs the metric cannot be computed from. */
export class LiquidityStressError extends Error {
  readonly code: LiquidityStressErrorCode;

  constructor(code: LiquidityStressErrorCode, message: string) {
    super(message);
    this.name = "LiquidityStressError";
    this.code = code;
  }
}

export function isLiquidityStressError(
  error: unknown
): error is LiquidityStressError {
  return error instanceof LiquidityStressError;
}

export type LiquidityStressOutcome =
  | { readonly ok: true; readonly value: LiquidityStress }
  | { readonly ok: false; readonly error: LiquidityStressError };

const ZERO = FixedPointDecimal.fromStroops(0n);

function validateThresholds(
  thresholds: LiquidityStressThresholds
): LiquidityStressError | null {
  if (
    thresholds.elevated.compareTo(ZERO) <= 0 ||
    thresholds.high.compareTo(thresholds.elevated) <= 0
  ) {
    return new LiquidityStressError(
      "invalid-thresholds",
      `liquidity stress thresholds must satisfy 0 < elevated < high (got elevated=${thresholds.elevated.toString()}, high=${thresholds.high.toString()})`
    );
  }
  return null;
}

/**
 * Level of an already-computed ratio against `thresholds`.
 *
 * @throws LiquidityStressError (`invalid-thresholds`) for cut-offs that are
 * not `0 < elevated < high`.
 */
export function liquidityStressLevel(
  ratio: FixedPointDecimal,
  thresholds: LiquidityStressThresholds = DEFAULT_LIQUIDITY_STRESS_THRESHOLDS
): LiquidityStressLevel {
  const invalid = validateThresholds(thresholds);
  if (invalid !== null) throw invalid;
  if (ratio.compareTo(thresholds.high) >= 0) return "high";
  if (ratio.compareTo(thresholds.elevated) >= 0) return "elevated";
  return "low";
}

/**
 * Stress ratio and level for a position against a market's liquidity.
 *
 * Pure: no I/O and no protocol dependency. Returns a typed error instead of
 * throwing (or dividing by zero) when `marketLiquidity` is zero or negative,
 * `positionValue` is negative, or the cut-offs are inconsistent.
 */
export function liquidityStress(
  positionValue: FixedPointDecimal,
  marketLiquidity: FixedPointDecimal,
  thresholds: LiquidityStressThresholds = DEFAULT_LIQUIDITY_STRESS_THRESHOLDS
): LiquidityStressOutcome {
  if (marketLiquidity.compareTo(ZERO) <= 0) {
    return {
      ok: false,
      error: new LiquidityStressError(
        "non-positive-liquidity",
        `market liquidity must be positive (got ${marketLiquidity.toString()})`
      ),
    };
  }
  if (positionValue.compareTo(ZERO) < 0) {
    return {
      ok: false,
      error: new LiquidityStressError(
        "negative-position",
        `position value must not be negative (got ${positionValue.toString()})`
      ),
    };
  }
  const invalid = validateThresholds(thresholds);
  if (invalid !== null) return { ok: false, error: invalid };

  const ratio = positionValue.div(marketLiquidity);
  return {
    ok: true,
    value: { ratio, level: liquidityStressLevel(ratio, thresholds) },
  };
}
