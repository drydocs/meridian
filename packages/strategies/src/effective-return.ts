import { YEAR_MILLISECONDS } from "./accrual";
import { FixedPointDecimal, STROOPS_PER_UNIT } from "./types";

export interface EffectiveReturnTerms {
  /** Advertised annualized rate before any deduction (0.05 for 5%). */
  readonly grossRate: FixedPointDecimal;
  /** Share of the gross yield taken as a fee, from 0 to 1. */
  readonly feeRate: FixedPointDecimal;
  /** Time after deposit during which funds cannot be withdrawn. */
  readonly lockPeriodMilliseconds: number;
  /** Flat cost of exiting, in the same asset units as the principal. */
  readonly withdrawalCost: FixedPointDecimal;
}

export interface HoldingPosition {
  readonly principal: FixedPointDecimal;
  readonly holdingPeriodMilliseconds: number;
}

export type LockStatus =
  | { readonly status: "withdrawable" }
  | {
      /** The lock outlasts the holding period, so funds cannot exit on time. */
      readonly status: "locked";
      readonly remainingMilliseconds: number;
    };

export interface EffectiveReturn {
  readonly grossYield: FixedPointDecimal;
  readonly fee: FixedPointDecimal;
  readonly withdrawalCost: FixedPointDecimal;
  /** Gross yield less the fee and withdrawal cost. Negative for a net loss. */
  readonly netYield: FixedPointDecimal;
  /** Advertised return over the holding period, as a fraction of principal. */
  readonly advertisedReturn: FixedPointDecimal;
  /**
   * Return after costs over the holding period, as a fraction of principal.
   * When `lock.status` is `locked` this is accrued but cannot yet be realized.
   */
  readonly adjustedReturn: FixedPointDecimal;
  readonly lock: LockStatus;
}

export interface MarketTerms extends EffectiveReturnTerms {
  readonly marketId: string;
}

export interface MarketComparisonRow extends EffectiveReturn {
  readonly marketId: string;
  /** Advertised annualized rate, as supplied. */
  readonly grossRate: FixedPointDecimal;
}

export interface MarketComparison extends HoldingPosition {
  readonly rows: readonly MarketComparisonRow[];
}

function assertDuration(value: number, field: string, minimum: 0 | 1): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RangeError(
      `${field} must be a ${minimum === 0 ? "non-negative" : "positive"} safe integer`
    );
  }
}

function assertNonNegative(value: FixedPointDecimal, field: string): void {
  if (value.toStroops() < 0n) {
    throw new RangeError(`${field} must be non-negative`);
  }
}

/** `amount / principal`, rounded down so that a loss is never understated. */
function returnOnPrincipal(
  amount: bigint,
  principal: bigint
): FixedPointDecimal {
  const numerator = amount * STROOPS_PER_UNIT;
  const quotient = numerator / principal;
  const roundsTowardZero = numerator < 0n && numerator % principal !== 0n;
  return FixedPointDecimal.fromStroops(
    roundsTowardZero ? quotient - 1n : quotient
  );
}

/**
 * Return on `principal` over one holding period, using simple interest on a
 * 365-day year. Yield rounds down and the fee rounds up to a whole stroop, so
 * rounding never overstates the adjusted return.
 */
export function calculateEffectiveReturn(
  terms: EffectiveReturnTerms,
  position: HoldingPosition
): EffectiveReturn {
  const principal = position.principal.toStroops();
  if (principal <= 0n) {
    throw new RangeError("principal must be positive");
  }
  assertDuration(
    position.holdingPeriodMilliseconds,
    "holdingPeriodMilliseconds",
    1
  );
  assertDuration(terms.lockPeriodMilliseconds, "lockPeriodMilliseconds", 0);
  assertNonNegative(terms.grossRate, "grossRate");
  assertNonNegative(terms.feeRate, "feeRate");
  assertNonNegative(terms.withdrawalCost, "withdrawalCost");
  if (terms.feeRate.toStroops() > STROOPS_PER_UNIT) {
    throw new RangeError("feeRate must not exceed 1");
  }

  const grossYield =
    (principal *
      terms.grossRate.toStroops() *
      BigInt(position.holdingPeriodMilliseconds)) /
    (STROOPS_PER_UNIT * YEAR_MILLISECONDS);
  const fee =
    (grossYield * terms.feeRate.toStroops() + STROOPS_PER_UNIT - 1n) /
    STROOPS_PER_UNIT;
  const netYield = grossYield - fee - terms.withdrawalCost.toStroops();
  const remainingMilliseconds =
    terms.lockPeriodMilliseconds - position.holdingPeriodMilliseconds;

  return {
    grossYield: FixedPointDecimal.fromStroops(grossYield),
    fee: FixedPointDecimal.fromStroops(fee),
    withdrawalCost: terms.withdrawalCost,
    netYield: FixedPointDecimal.fromStroops(netYield),
    advertisedReturn: returnOnPrincipal(grossYield, principal),
    adjustedReturn: returnOnPrincipal(netYield, principal),
    lock:
      remainingMilliseconds > 0
        ? { status: "locked", remainingMilliseconds }
        : { status: "withdrawable" },
  };
}

/**
 * Compares markets for one principal and one holding period, shared by every
 * row. Markets that can be exited on time come first, then higher adjusted
 * return, then market ID. Locked markets stay in the result and are flagged.
 */
export function compareMarketReturns(
  markets: readonly MarketTerms[],
  position: HoldingPosition
): MarketComparison {
  const seen = new Set<string>();
  const rows = markets.map((market): MarketComparisonRow => {
    if (seen.has(market.marketId)) {
      throw new RangeError(
        `markets contains a duplicate marketId: ${market.marketId}`
      );
    }
    seen.add(market.marketId);
    return {
      marketId: market.marketId,
      grossRate: market.grossRate,
      ...calculateEffectiveReturn(market, position),
    };
  });

  rows.sort((left, right) => {
    if (left.lock.status !== right.lock.status) {
      return left.lock.status === "withdrawable" ? -1 : 1;
    }
    const byReturn = right.adjustedReturn.compareTo(left.adjustedReturn);
    if (byReturn !== 0) {
      return byReturn;
    }
    return left.marketId < right.marketId ? -1 : 1;
  });

  return {
    principal: position.principal,
    holdingPeriodMilliseconds: position.holdingPeriodMilliseconds,
    rows,
  };
}
