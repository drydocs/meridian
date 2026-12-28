/**
 * Effective-return adjustments for market comparisons (#1787).
 *
 * The advertised rate alone can misrank markets: fees, a lock period and
 * withdrawal friction change what a user actually keeps over a holding
 * period. This module is the pure, simulation-only model for that
 * adjustment; the comparison table from #1255 can render
 * `advertisedReturnStroops` beside `effectiveReturnStroops` from
 * {@link buildMarketComparison} without re-deriving the maths.
 *
 * Fixed-point contract: money is `bigint` stroops (1 USDC = 10_000_000
 * stroops, as elsewhere in the SDK) and every rate is integer basis points
 * (10_000 bps = 100%). No floating point is used. Each component
 * (gross yield, fee, withdrawal cost) is rounded half-up to whole stroops
 * exactly once, and the effective return is the sum of those rounded
 * components, so the reported figures always add up.
 *
 * Model (simple, non-compounding, annual gross rate pro-rated by days):
 *   grossYield     = principal * grossRateBps/10_000 * holdingDays/365
 *   fee            = grossYield * feeRateBps/10_000   (performance fee)
 *   withdrawalCost = (principal + grossYield - fee) * withdrawalCostBps/10_000
 *   effective      = grossYield - fee - withdrawalCost
 */

export const BPS_DENOMINATOR = 10_000n;
export const DAYS_PER_YEAR = 365n;

export interface EffectiveReturnInput {
  /** Amount deposited, in stroops. Must be >= 0. */
  principalStroops: bigint;
  /** Advertised annual gross rate, integer bps (1_000 = 10%/yr). >= 0. */
  grossRateBps: number;
  /** Fee on the gross yield, integer bps. 0..10_000. Default 0. */
  feeRateBps?: number;
  /** Days funds stay locked before withdrawal is possible. >= 0. Default 0. */
  lockPeriodDays?: number;
  /** Exit friction on the ending balance, integer bps. 0..10_000. Default 0. */
  withdrawalCostBps?: number;
  /** Holding period the return is measured over, in days. Must be > 0. */
  holdingPeriodDays: number;
}

export interface EffectiveReturn {
  /** Yield at the advertised rate alone, in stroops. */
  advertisedReturnStroops: bigint;
  /** Fee deducted from the gross yield, in stroops. */
  feeStroops: bigint;
  /** Withdrawal cost deducted from the ending balance, in stroops. */
  withdrawalCostStroops: bigint;
  /** advertised - fee - withdrawal cost, in stroops. May be negative. */
  effectiveReturnStroops: bigint;
  /** Effective return annualised back to bps of principal (0 if principal 0). */
  effectiveRateBps: bigint;
  holdingPeriodDays: number;
  lockPeriodDays: number;
  /**
   * True when the lock outlasts the holding period: the position cannot be
   * withdrawn at the end of the holding period, so the effective figure is
   * a projection, not a realisable exit value. Reported, never ignored.
   */
  lockExceedsHoldingPeriod: boolean;
  /** Days still locked after the holding period ends (0 when withdrawable). */
  excessLockDays: number;
  withdrawableAtHoldingEnd: boolean;
}

function requireBps(name: string, value: number, max?: number): bigint {
  if (
    !Number.isInteger(value) ||
    value < 0 ||
    (max !== undefined && value > max)
  ) {
    throw new RangeError(
      `${name} must be an integer between 0 and ${max ?? "unbounded"}, received: ${value}`
    );
  }
  return BigInt(value);
}

function requireDays(name: string, value: number, min: number): number {
  if (!Number.isInteger(value) || value < min) {
    throw new RangeError(
      `${name} must be an integer >= ${min}, received: ${value}`
    );
  }
  return value;
}

/** numerator/denominator rounded half-up; both must be non-negative. */
function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator / 2n) / denominator;
}

export function calculateEffectiveReturn(
  input: EffectiveReturnInput
): EffectiveReturn {
  if (input.principalStroops < 0n) {
    throw new RangeError(
      `principalStroops must be >= 0, received: ${input.principalStroops}`
    );
  }
  const grossRateBps = requireBps("grossRateBps", input.grossRateBps);
  const feeRateBps = requireBps("feeRateBps", input.feeRateBps ?? 0, 10_000);
  const withdrawalCostBps = requireBps(
    "withdrawalCostBps",
    input.withdrawalCostBps ?? 0,
    10_000
  );
  const lockPeriodDays = requireDays(
    "lockPeriodDays",
    input.lockPeriodDays ?? 0,
    0
  );
  const holdingPeriodDays = requireDays(
    "holdingPeriodDays",
    input.holdingPeriodDays,
    1
  );

  const advertisedReturnStroops = divRoundHalfUp(
    input.principalStroops * grossRateBps * BigInt(holdingPeriodDays),
    BPS_DENOMINATOR * DAYS_PER_YEAR
  );
  const feeStroops = divRoundHalfUp(
    advertisedReturnStroops * feeRateBps,
    BPS_DENOMINATOR
  );
  const endingBalance =
    input.principalStroops + advertisedReturnStroops - feeStroops;
  const withdrawalCostStroops = divRoundHalfUp(
    endingBalance * withdrawalCostBps,
    BPS_DENOMINATOR
  );
  const effectiveReturnStroops =
    advertisedReturnStroops - feeStroops - withdrawalCostStroops;

  const excessLockDays = Math.max(0, lockPeriodDays - holdingPeriodDays);

  return {
    advertisedReturnStroops,
    feeStroops,
    withdrawalCostStroops,
    effectiveReturnStroops,
    effectiveRateBps:
      input.principalStroops === 0n
        ? 0n
        : (effectiveReturnStroops * BPS_DENOMINATOR * DAYS_PER_YEAR) /
          (input.principalStroops * BigInt(holdingPeriodDays)),
    holdingPeriodDays,
    lockPeriodDays,
    lockExceedsHoldingPeriod: excessLockDays > 0,
    excessLockDays,
    withdrawableAtHoldingEnd: excessLockDays === 0,
  };
}

export interface MarketComparisonInput {
  /** Stable market identifier, echoed back on the row. */
  marketId: string;
  principalStroops: bigint;
  grossRateBps: number;
  feeRateBps?: number;
  lockPeriodDays?: number;
  withdrawalCostBps?: number;
}

export interface MarketComparisonRow extends EffectiveReturn {
  marketId: string;
  grossRateBps: number;
}

/**
 * Build comparison rows for several markets over one shared holding
 * period, so every market is measured over exactly the same window.
 * Rows are ranked by effective return (descending); markets still locked
 * at the end of the holding period rank after withdrawable ones, since
 * their figure cannot be realised at exit. Ties keep input order.
 */
export function buildMarketComparison(
  markets: readonly MarketComparisonInput[],
  holdingPeriodDays: number
): MarketComparisonRow[] {
  requireDays("holdingPeriodDays", holdingPeriodDays, 1);
  return markets
    .map((market, index) => ({
      index,
      row: {
        marketId: market.marketId,
        grossRateBps: market.grossRateBps,
        ...calculateEffectiveReturn({ ...market, holdingPeriodDays }),
      } satisfies MarketComparisonRow,
    }))
    .sort((a, b) => {
      if (a.row.withdrawableAtHoldingEnd !== b.row.withdrawableAtHoldingEnd) {
        return a.row.withdrawableAtHoldingEnd ? -1 : 1;
      }
      if (a.row.effectiveReturnStroops !== b.row.effectiveReturnStroops) {
        return a.row.effectiveReturnStroops > b.row.effectiveReturnStroops
          ? -1
          : 1;
      }
      return a.index - b.index;
    })
    .map(({ row }) => row);
}
