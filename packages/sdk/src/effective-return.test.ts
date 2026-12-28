import { describe, expect, it } from "vitest";
import {
  buildMarketComparison,
  calculateEffectiveReturn,
} from "./effective-return.js";

// 1_000 USDC in stroops; 10%/yr over a full year advertises 100 USDC.
const PRINCIPAL = 1_000n * 10_000_000n;
const USDC = 10_000_000n;

describe("calculateEffectiveReturn", () => {
  it("returns the advertised return when nothing adjusts it", () => {
    const r = calculateEffectiveReturn({
      principalStroops: PRINCIPAL,
      grossRateBps: 1_000,
      holdingPeriodDays: 365,
    });
    expect(r.advertisedReturnStroops).toBe(100n * USDC);
    expect(r.feeStroops).toBe(0n);
    expect(r.withdrawalCostStroops).toBe(0n);
    expect(r.effectiveReturnStroops).toBe(100n * USDC);
    expect(r.effectiveRateBps).toBe(1_000n);
    expect(r.lockExceedsHoldingPeriod).toBe(false);
    expect(r.withdrawableAtHoldingEnd).toBe(true);
  });

  it("pro-rates the annual rate over the holding period", () => {
    const r = calculateEffectiveReturn({
      principalStroops: PRINCIPAL,
      grossRateBps: 1_000,
      holdingPeriodDays: 73, // one fifth of a year
    });
    expect(r.effectiveReturnStroops).toBe(20n * USDC);
  });

  it("deducts a fee charged on the gross yield", () => {
    const r = calculateEffectiveReturn({
      principalStroops: PRINCIPAL,
      grossRateBps: 1_000,
      feeRateBps: 1_000, // 10% of the 100 USDC yield
      holdingPeriodDays: 365,
    });
    expect(r.feeStroops).toBe(10n * USDC);
    expect(r.effectiveReturnStroops).toBe(90n * USDC);
    expect(r.effectiveRateBps).toBe(900n);
  });

  it("reports a lock period longer than the holding period", () => {
    const r = calculateEffectiveReturn({
      principalStroops: PRINCIPAL,
      grossRateBps: 1_000,
      lockPeriodDays: 90,
      holdingPeriodDays: 30,
    });
    expect(r.lockExceedsHoldingPeriod).toBe(true);
    expect(r.excessLockDays).toBe(60);
    expect(r.withdrawableAtHoldingEnd).toBe(false);
    // The projected figure is still shown, not silently zeroed.
    expect(r.effectiveReturnStroops).toBeGreaterThan(0n);
  });

  it("treats a lock ending exactly at the holding end as withdrawable", () => {
    const r = calculateEffectiveReturn({
      principalStroops: PRINCIPAL,
      grossRateBps: 1_000,
      lockPeriodDays: 30,
      holdingPeriodDays: 30,
    });
    expect(r.lockExceedsHoldingPeriod).toBe(false);
    expect(r.withdrawableAtHoldingEnd).toBe(true);
  });

  it("deducts the withdrawal cost from the ending balance", () => {
    const r = calculateEffectiveReturn({
      principalStroops: PRINCIPAL,
      grossRateBps: 1_000,
      withdrawalCostBps: 100, // 1% of 1_100 USDC ending balance
      holdingPeriodDays: 365,
    });
    expect(r.withdrawalCostStroops).toBe(11n * USDC);
    expect(r.effectiveReturnStroops).toBe(89n * USDC);
  });

  it("combines fee and withdrawal cost so components add up", () => {
    const r = calculateEffectiveReturn({
      principalStroops: PRINCIPAL,
      grossRateBps: 1_200,
      feeRateBps: 500,
      withdrawalCostBps: 50,
      lockPeriodDays: 10,
      holdingPeriodDays: 180,
    });
    expect(r.effectiveReturnStroops).toBe(
      r.advertisedReturnStroops - r.feeStroops - r.withdrawalCostStroops
    );
    expect(r.effectiveReturnStroops).toBeLessThan(r.advertisedReturnStroops);
  });

  it("can go negative when exit friction exceeds the yield", () => {
    const r = calculateEffectiveReturn({
      principalStroops: PRINCIPAL,
      grossRateBps: 100,
      withdrawalCostBps: 500,
      holdingPeriodDays: 30,
    });
    expect(r.effectiveReturnStroops).toBeLessThan(0n);
  });

  it("rejects invalid inputs instead of guessing", () => {
    const base = {
      principalStroops: PRINCIPAL,
      grossRateBps: 1_000,
      holdingPeriodDays: 365,
    };
    expect(() =>
      calculateEffectiveReturn({ ...base, principalStroops: -1n })
    ).toThrow(RangeError);
    expect(() =>
      calculateEffectiveReturn({ ...base, holdingPeriodDays: 0 })
    ).toThrow(RangeError);
    expect(() =>
      calculateEffectiveReturn({ ...base, feeRateBps: 10_001 })
    ).toThrow(RangeError);
    expect(() =>
      calculateEffectiveReturn({ ...base, grossRateBps: 10.5 })
    ).toThrow(RangeError);
    expect(() =>
      calculateEffectiveReturn({ ...base, lockPeriodDays: -1 })
    ).toThrow(RangeError);
  });
});

describe("buildMarketComparison", () => {
  it("shows adjusted beside advertised over one shared holding period", () => {
    const rows = buildMarketComparison(
      [
        { marketId: "plain", principalStroops: PRINCIPAL, grossRateBps: 1_000 },
        {
          marketId: "fee-heavy",
          principalStroops: PRINCIPAL,
          grossRateBps: 1_100,
          feeRateBps: 2_000,
          withdrawalCostBps: 100,
        },
      ],
      365
    );
    // Same advertised ranking would put fee-heavy first; effective flips it.
    expect(rows.map((r) => r.marketId)).toEqual(["plain", "fee-heavy"]);
    expect(rows[0]!.advertisedReturnStroops).toBe(100n * USDC);
    expect(rows[0]!.effectiveReturnStroops).toBe(100n * USDC);
    expect(rows[1]!.advertisedReturnStroops).toBe(110n * USDC);
    expect(rows[1]!.effectiveReturnStroops).toBeLessThan(100n * USDC);
    expect(rows.every((r) => r.holdingPeriodDays === 365)).toBe(true);
  });

  it("ranks still-locked markets after withdrawable ones", () => {
    const rows = buildMarketComparison(
      [
        {
          marketId: "locked",
          principalStroops: PRINCIPAL,
          grossRateBps: 5_000,
          lockPeriodDays: 365,
        },
        { marketId: "open", principalStroops: PRINCIPAL, grossRateBps: 500 },
      ],
      30
    );
    expect(rows.map((r) => r.marketId)).toEqual(["open", "locked"]);
    expect(rows[1]!.lockExceedsHoldingPeriod).toBe(true);
  });
});
