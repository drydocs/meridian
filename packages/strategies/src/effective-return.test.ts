import { describe, expect, it } from "vitest";
import {
  calculateEffectiveReturn,
  compareMarketReturns,
  FixedPointDecimal,
} from "./index";
import type { EffectiveReturnTerms, HoldingPosition } from "./index";

const decimal = (value: string) => FixedPointDecimal.fromString(value);
const DAY = 24 * 60 * 60 * 1000;
const YEAR = 365 * DAY;

const terms = (
  overrides: Partial<EffectiveReturnTerms> = {}
): EffectiveReturnTerms => ({
  grossRate: decimal("0.1"),
  feeRate: decimal("0"),
  lockPeriodMilliseconds: 0,
  withdrawalCost: decimal("0"),
  ...overrides,
});

const position = (
  overrides: Partial<HoldingPosition> = {}
): HoldingPosition => ({
  principal: decimal("1000"),
  holdingPeriodMilliseconds: YEAR,
  ...overrides,
});

describe("calculateEffectiveReturn", () => {
  it("matches the advertised return when nothing is deducted", () => {
    const result = calculateEffectiveReturn(terms(), position());

    expect(result.grossYield.toString()).toBe("100");
    expect(result.advertisedReturn.toString()).toBe("0.1");
    expect(result.adjustedReturn.toString()).toBe("0.1");
    expect(result.lock).toEqual({ status: "withdrawable" });
  });

  it("scales the return to the holding period", () => {
    const result = calculateEffectiveReturn(
      terms(),
      position({ holdingPeriodMilliseconds: 73 * DAY })
    );

    expect(result.adjustedReturn.toString()).toBe("0.02");
  });

  it("deducts the fee from the yield", () => {
    const result = calculateEffectiveReturn(
      terms({ feeRate: decimal("0.2") }),
      position()
    );

    expect(result.fee.toString()).toBe("20");
    expect(result.advertisedReturn.toString()).toBe("0.1");
    expect(result.adjustedReturn.toString()).toBe("0.08");
  });

  it("deducts the withdrawal cost once, whatever the holding period", () => {
    const costly = terms({ withdrawalCost: decimal("5") });

    expect(
      calculateEffectiveReturn(costly, position()).adjustedReturn.toString()
    ).toBe("0.095");
    expect(
      calculateEffectiveReturn(
        costly,
        position({ holdingPeriodMilliseconds: 73 * DAY })
      ).adjustedReturn.toString()
    ).toBe("0.015");
  });

  it("reports a loss when the withdrawal cost exceeds the yield", () => {
    const result = calculateEffectiveReturn(
      terms({ withdrawalCost: decimal("150") }),
      position()
    );

    expect(result.netYield.toString()).toBe("-50");
    expect(result.adjustedReturn.toString()).toBe("-0.05");
  });

  it("reports a lock that outlasts the holding period", () => {
    const result = calculateEffectiveReturn(
      terms({ lockPeriodMilliseconds: 90 * DAY }),
      position({ holdingPeriodMilliseconds: 73 * DAY })
    );

    expect(result.lock).toEqual({
      status: "locked",
      remainingMilliseconds: 17 * DAY,
    });
    expect(result.adjustedReturn.toString()).toBe("0.02");
  });

  it("allows an exit when the lock ends with the holding period", () => {
    const result = calculateEffectiveReturn(
      terms({ lockPeriodMilliseconds: 73 * DAY }),
      position({ holdingPeriodMilliseconds: 73 * DAY })
    );

    expect(result.lock).toEqual({ status: "withdrawable" });
  });

  it("rounds yield down and fees up to a whole stroop", () => {
    const result = calculateEffectiveReturn(
      terms({ grossRate: decimal("0.15"), feeRate: decimal("0.5") }),
      position({ principal: decimal("0.0000010") })
    );

    expect(result.grossYield.toStroops()).toBe(1n);
    expect(result.fee.toStroops()).toBe(1n);
    expect(result.netYield.toStroops()).toBe(0n);
  });

  it("rounds a fractional loss away from zero", () => {
    const result = calculateEffectiveReturn(
      terms({ grossRate: decimal("0"), withdrawalCost: decimal("1") }),
      position({ principal: decimal("3") })
    );

    expect(result.adjustedReturn.toStroops()).toBe(-3_333_334n);
  });

  it.each([
    ["grossRate", terms({ grossRate: decimal("-0.1") }), position()],
    ["feeRate", terms({ feeRate: decimal("-0.1") }), position()],
    ["feeRate", terms({ feeRate: decimal("1.1") }), position()],
    ["withdrawalCost", terms({ withdrawalCost: decimal("-1") }), position()],
    ["lockPeriod", terms({ lockPeriodMilliseconds: -1 }), position()],
    ["lockPeriod", terms({ lockPeriodMilliseconds: NaN }), position()],
    ["principal", terms(), position({ principal: decimal("0") })],
    ["holdingPeriod", terms(), position({ holdingPeriodMilliseconds: 0 })],
    ["holdingPeriod", terms(), position({ holdingPeriodMilliseconds: 1.5 })],
  ])("rejects an invalid %s", (field, invalidTerms, invalidPosition) => {
    expect(() =>
      calculateEffectiveReturn(invalidTerms, invalidPosition)
    ).toThrow(field);
  });
});

describe("compareMarketReturns", () => {
  it("carries both figures and ranks by the adjusted one", () => {
    const comparison = compareMarketReturns(
      [
        {
          marketId: "high-rate",
          ...terms({
            grossRate: decimal("0.12"),
            feeRate: decimal("0.25"),
            withdrawalCost: decimal("10"),
          }),
        },
        { marketId: "low-cost", ...terms() },
      ],
      position()
    );

    expect(
      comparison.rows.map((row) => [
        row.marketId,
        row.grossRate.toString(),
        row.advertisedReturn.toString(),
        row.adjustedReturn.toString(),
      ])
    ).toEqual([
      ["low-cost", "0.1", "0.1", "0.1"],
      ["high-rate", "0.12", "0.12", "0.08"],
    ]);
  });

  it("uses one holding period and flags locked markets after the rest", () => {
    const comparison = compareMarketReturns(
      [
        {
          marketId: "locked",
          ...terms({
            grossRate: decimal("0.5"),
            lockPeriodMilliseconds: 90 * DAY,
          }),
        },
        { marketId: "b", ...terms() },
        { marketId: "a", ...terms() },
      ],
      position({ holdingPeriodMilliseconds: 73 * DAY })
    );

    expect(comparison.holdingPeriodMilliseconds).toBe(73 * DAY);
    expect(comparison.rows.map((row) => row.marketId)).toEqual([
      "a",
      "b",
      "locked",
    ]);
    expect(comparison.rows[2]?.lock).toEqual({
      status: "locked",
      remainingMilliseconds: 17 * DAY,
    });
  });

  it("rejects duplicate market IDs", () => {
    const market = { marketId: "same", ...terms() };

    expect(() => compareMarketReturns([market, market], position())).toThrow(
      "duplicate marketId: same"
    );
  });
});
