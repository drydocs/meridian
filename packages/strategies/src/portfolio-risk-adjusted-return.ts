import { Decimal } from "./decimal";
import { sharpeRatio } from "./risk-metrics";
import type { VarianceMode } from "./risk-metrics";

/**
 * Portfolio-level risk-adjusted return (#1789).
 *
 * The portfolio view shows the aggregate return across runs (#1788) with no
 * measure of the risk taken to earn it, so two portfolios with the same
 * return look equally good. This is the same figure the per-run report
 * already uses — the Sharpe ratio from `risk-metrics.ts`, i.e.
 * `(mean(returns) - riskFreePerPeriod) / stdev(returns)` with population
 * dispersion by default — applied to the portfolio return series instead of
 * one run's series. Delegating to `sharpeRatio` rather than re-deriving the
 * formula is what guarantees the two figures can never drift apart: a
 * single-run portfolio returns exactly the per-run value (proven by test).
 *
 * Conventions, matching the existing metrics:
 * - `riskFreePerPeriod` is the engine's configured per-period risk-free rate
 *   (the same value `report-builder.ts` takes as `riskFreePerPeriod` and
 *   defaults to 0). A caller holding an annual rate converts it first.
 * - Pure and deterministic: fixed-point `Decimal` arithmetic via
 *   `sharpeRatio`, no clock, no I/O, the input series is never mutated.
 */

/**
 * Fewest return observations a risk-adjusted figure can be computed from:
 * one observation has no dispersion to divide by. Callers that want a
 * stricter floor for a portfolio view pass `minimumObservations`.
 */
export const MIN_PORTFOLIO_RETURN_OBSERVATIONS = 2;

export type PortfolioRiskAdjustedReturnErrorCode =
  | "insufficient-observations"
  | "zero-volatility"
  | "invalid-minimum-observations";

/** Typed failure for `portfolioRiskAdjustedReturn`, with a stable `code`. */
export class PortfolioRiskAdjustedReturnError extends Error {
  readonly code: PortfolioRiskAdjustedReturnErrorCode;

  constructor(code: PortfolioRiskAdjustedReturnErrorCode, message: string) {
    super(message);
    this.name = "PortfolioRiskAdjustedReturnError";
    this.code = code;
  }
}

export interface PortfolioRiskAdjustedReturnOptions {
  /**
   * Per-period risk-free rate from the engine configuration, subtracted from
   * the mean return. Defaults to 0, as in `report-builder.ts`.
   */
  readonly riskFreePerPeriod?: Decimal;
  /**
   * Minimum number of return observations required. Defaults to
   * `MIN_PORTFOLIO_RETURN_OBSERVATIONS`; must be an integer at or above it.
   */
  readonly minimumObservations?: number;
  /** Dispersion denominator, as in `sharpeRatio`. Defaults to `"population"`. */
  readonly varianceMode?: VarianceMode;
}

/**
 * Risk-adjusted return of a portfolio return series, per period. Annualize
 * with `annualizeSharpe` from `risk-metrics.ts` if a yearly figure is needed.
 *
 * Throws `PortfolioRiskAdjustedReturnError`:
 * - `"insufficient-observations"` below the minimum observation count,
 * - `"zero-volatility"` for a constant series (no dispersion to divide by,
 *   rather than a division by zero),
 * - `"invalid-minimum-observations"` for a minimum below the floor or not
 *   an integer.
 */
export function portfolioRiskAdjustedReturn(
  returns: readonly Decimal[],
  options: PortfolioRiskAdjustedReturnOptions = {}
): Decimal {
  const minimum =
    options.minimumObservations ?? MIN_PORTFOLIO_RETURN_OBSERVATIONS;
  if (
    !Number.isInteger(minimum) ||
    minimum < MIN_PORTFOLIO_RETURN_OBSERVATIONS
  ) {
    throw new PortfolioRiskAdjustedReturnError(
      "invalid-minimum-observations",
      `minimumObservations must be an integer >= ${MIN_PORTFOLIO_RETURN_OBSERVATIONS}, got ${minimum}`
    );
  }
  if (returns.length < minimum) {
    throw new PortfolioRiskAdjustedReturnError(
      "insufficient-observations",
      `portfolioRiskAdjustedReturn needs at least ${minimum} return observations, got ${returns.length}`
    );
  }
  const first = returns[0];
  if (
    first !== undefined &&
    returns.every((value) => value.sub(first).isZero())
  ) {
    throw new PortfolioRiskAdjustedReturnError(
      "zero-volatility",
      "portfolioRiskAdjustedReturn is undefined for a zero-volatility return series"
    );
  }
  return sharpeRatio(
    returns,
    options.riskFreePerPeriod ?? Decimal.zero(),
    options.varianceMode ?? "population"
  );
}
