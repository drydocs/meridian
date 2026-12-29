import { Decimal } from "./decimal";

/**
 * Depth-aware deposit capacity check (#1779).
 *
 * Measures what share of a market's available liquidity depth a target deposit
 * would consume and classifies that share against configurable cut-offs. The
 * cut-off configuration shape (`LiquidityShareCutoffs`) is shared with the
 * liquidity stress metric (#1775) so both metrics use one convention.
 */

/** Minimum decimal scale for reported depth shares, matching `risk-metrics.ts`. */
const CAPACITY_SHARE_SCALE = 18;

/**
 * Cut-offs for classifying a depth-relative liquidity share into three bands.
 *
 * Shared configuration shape for deposit capacity (#1779) and liquidity stress
 * (#1775). Both fields are fractional shares of market depth (for example,
 * `0.05` = 5% of depth) and must satisfy `0 < warning < critical`:
 * - `share <= warning` -> `"fits"` (capacity) / `"low"` (stress)
 * - `warning < share <= critical` -> `"strains"` (capacity) / `"elevated"` (stress)
 * - `share > critical` -> `"exceeds"` (capacity) / `"high"` (stress)
 */
export interface LiquidityShareCutoffs {
  /** Inclusive upper bound of the comfortable band (`fits` / `low`). Must be > 0. */
  readonly warning: Decimal;
  /** Inclusive upper bound of the strained band (`strains` / `elevated`). Must be > `warning`. */
  readonly critical: Decimal;
}

/**
 * Default cut-offs for depth-relative liquidity checks:
 * - `warning`: `0.05` (5% of market depth) — deposits up to and including 5%
 *   of depth fit without materially moving utilization or rates.
 * - `critical`: `0.20` (20% of market depth) — deposits above 5% and up to 20%
 *   strain market depth; deposits strictly above 20% exceed comfortable capacity.
 */
export const DEFAULT_LIQUIDITY_SHARE_CUTOFFS: LiquidityShareCutoffs =
  Object.freeze({
    warning: Decimal.fromString("0.05"),
    critical: Decimal.fromString("0.20"),
  });

/** Capacity classification for a target deposit relative to market depth. */
export type DepositCapacityLevel = "fits" | "strains" | "exceeds";

/** Successful result of a depth-aware deposit capacity check. */
export interface DepositCapacityCheck {
  /**
   * Fraction of market depth used (`targetDeposit / marketDepth`), computed at
   * scale 18 or the widest input scale when larger. For example, `0.05` means
   * the deposit uses 5% of available market depth.
   */
  readonly share: Decimal;
  /** Classification of `share` against `cutoffs`. */
  readonly level: DepositCapacityLevel;
  /** Resolved cut-offs applied to produce `level`. */
  readonly cutoffs: LiquidityShareCutoffs;
}

/** Typed failure returned by {@link checkDepositCapacity}. */
export type DepositCapacityError =
  | {
      readonly kind: "non-positive-depth";
      readonly message: string;
      readonly marketDepth: Decimal;
    }
  | {
      readonly kind: "negative-deposit";
      readonly message: string;
      readonly targetDeposit: Decimal;
    }
  | {
      readonly kind: "invalid-cutoffs";
      readonly message: string;
      readonly cutoffs: LiquidityShareCutoffs;
    };

/** Discriminated outcome returned by {@link checkDepositCapacity}. */
export type DepositCapacityOutcome =
  | { readonly ok: true; readonly value: DepositCapacityCheck }
  | { readonly ok: false; readonly error: DepositCapacityError };

/**
 * Minimal protocol-agnostic market depth descriptor consumed by market
 * comparison helpers.
 */
export interface MarketDepthInput {
  readonly marketId: string;
  /** Available liquidity depth in the same unit as the target deposit. */
  readonly marketDepth: Decimal;
}

/** Market comparison entry enriched with its deposit capacity check outcome. */
export type MarketCapacityComparisonEntry<
  TMarket extends MarketDepthInput = MarketDepthInput,
> = TMarket & {
  readonly capacity: DepositCapacityOutcome;
};

/**
 * Compares the exact rational `numerator / denominator` against `cutoff` via
 * cross-multiplication in `bigint`, avoiding division rounding at boundaries.
 * Assumes `denominator` is strictly positive.
 */
function compareRatioToCutoff(
  numerator: Decimal,
  denominator: Decimal,
  cutoff: Decimal
): -1 | 0 | 1 {
  const lhs = numerator.raw * 10n ** BigInt(denominator.scale + cutoff.scale);
  const rhs = cutoff.raw * denominator.raw * 10n ** BigInt(numerator.scale);
  if (lhs < rhs) return -1;
  if (lhs > rhs) return 1;
  return 0;
}

function resolveCutoffs(
  cutoffs?: Partial<LiquidityShareCutoffs>
): LiquidityShareCutoffs {
  return {
    warning: cutoffs?.warning ?? DEFAULT_LIQUIDITY_SHARE_CUTOFFS.warning,
    critical: cutoffs?.critical ?? DEFAULT_LIQUIDITY_SHARE_CUTOFFS.critical,
  };
}

/**
 * Checks what share of a market's depth a target deposit would use and
 * classifies it as `"fits"`, `"strains"`, or `"exceeds"` against `cutoffs`
 * (defaulting to {@link DEFAULT_LIQUIDITY_SHARE_CUTOFFS}).
 *
 * Boundary classification uses exact fixed-point cross-multiplication so
 * rounding in `share` never shifts a value across a cut-off.
 *
 * Returns a typed {@link DepositCapacityError} when cut-offs are invalid
 * (`warning <= 0` or `critical <= warning`), `marketDepth <= 0`, or
 * `targetDeposit < 0`.
 */
export function checkDepositCapacity(
  targetDeposit: Decimal,
  marketDepth: Decimal,
  cutoffs?: Partial<LiquidityShareCutoffs>
): DepositCapacityOutcome {
  const resolved = resolveCutoffs(cutoffs);

  if (!resolved.warning.isPositive()) {
    return {
      ok: false,
      error: {
        kind: "invalid-cutoffs",
        message: `Warning cut-off must be positive, received ${resolved.warning.toString()}`,
        cutoffs: resolved,
      },
    };
  }

  if (!resolved.critical.gt(resolved.warning)) {
    return {
      ok: false,
      error: {
        kind: "invalid-cutoffs",
        message: `Critical cut-off (${resolved.critical.toString()}) must be greater than warning cut-off (${resolved.warning.toString()})`,
        cutoffs: resolved,
      },
    };
  }

  if (!marketDepth.isPositive()) {
    return {
      ok: false,
      error: {
        kind: "non-positive-depth",
        message: `Market depth must be positive, received ${marketDepth.toString()}`,
        marketDepth,
      },
    };
  }

  if (targetDeposit.isNegative()) {
    return {
      ok: false,
      error: {
        kind: "negative-deposit",
        message: `Target deposit cannot be negative, received ${targetDeposit.toString()}`,
        targetDeposit,
      },
    };
  }

  const scale = Math.max(
    CAPACITY_SHARE_SCALE,
    targetDeposit.scale,
    marketDepth.scale
  );
  const share = targetDeposit.rescale(scale).div(marketDepth.rescale(scale));

  let level: DepositCapacityLevel;
  if (compareRatioToCutoff(targetDeposit, marketDepth, resolved.warning) <= 0) {
    level = "fits";
  } else if (
    compareRatioToCutoff(targetDeposit, marketDepth, resolved.critical) <= 0
  ) {
    level = "strains";
  } else {
    level = "exceeds";
  }

  return {
    ok: true,
    value: {
      share,
      level,
      cutoffs: resolved,
    },
  };
}

/**
 * Evaluates deposit capacity for `targetDeposit` across a list of markets,
 * attaching each market's {@link DepositCapacityOutcome} under `capacity`.
 *
 * Preserves input order and every additional field on each market object. Each
 * market is checked independently, so a market with invalid depth produces a
 * typed error on its own entry without failing the rest of the comparison.
 */
export function evaluateMarketCapacities<TMarket extends MarketDepthInput>(
  markets: readonly TMarket[],
  targetDeposit: Decimal,
  cutoffs?: Partial<LiquidityShareCutoffs>
): readonly MarketCapacityComparisonEntry<TMarket>[] {
  return markets.map((market) => ({
    ...market,
    capacity: checkDepositCapacity(targetDeposit, market.marketDepth, cutoffs),
  }));
}
