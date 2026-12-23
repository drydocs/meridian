import { describe, expect, it } from "vitest";
import {
  DEFAULT_LIQUIDITY_STRESS_THRESHOLDS,
  LiquidityStressError,
  isLiquidityStressError,
  liquidityStress,
  liquidityStressLevel,
} from "./liquidity-stress";
import type { LiquidityStressThresholds } from "./liquidity-stress";
import { FixedPointDecimal } from "./types";

const fp = (value: string) => FixedPointDecimal.fromString(value);

function ok(
  position: string,
  liquidity: string,
  thresholds?: LiquidityStressThresholds
) {
  const outcome = liquidityStress(fp(position), fp(liquidity), thresholds);
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

describe("liquidityStress", () => {
  it("is the position value over market liquidity, in stroops", () => {
    const stress = ok("100000", "10000000");
    expect(stress.ratio.toString()).toBe("0.01");
    expect(stress.ratio.toStroops()).toBe(100_000n);
  });

  it("separates the issue's two markets: a large deposit in a shallow market is high", () => {
    // $100,000 into a $10,000 market vs a $10,000,000 market.
    expect(ok("100000", "10000")).toEqual({ ratio: fp("10"), level: "high" });
    expect(ok("100000", "10000000").level).toBe("low");
  });

  it("reports each level with the default cut-offs", () => {
    expect(ok("10", "1000").level).toBe("low"); // 1%
    expect(ok("100", "1000").level).toBe("elevated"); // 10%
    expect(ok("500", "1000").level).toBe("high"); // 50%
  });

  it("puts each cut-off in the higher level", () => {
    // 5% is exactly `elevated`, one stroop below it is `low`.
    expect(ok("50", "1000").level).toBe("elevated");
    expect(ok("49.9999999", "1000").level).toBe("low");
    // 20% is exactly `high`, one stroop below it is `elevated`.
    expect(ok("200", "1000").level).toBe("high");
    expect(ok("199.9999999", "1000").level).toBe("elevated");
  });

  it("treats an empty position as low stress", () => {
    expect(ok("0", "1000")).toEqual({ ratio: fp("0"), level: "low" });
  });

  it("truncates the ratio toward zero like FixedPointDecimal division", () => {
    expect(ok("1", "3").ratio.toString()).toBe("0.3333333");
  });

  it("documents the default cut-offs as 5% and 20%", () => {
    expect(DEFAULT_LIQUIDITY_STRESS_THRESHOLDS.elevated.toString()).toBe(
      "0.05"
    );
    expect(DEFAULT_LIQUIDITY_STRESS_THRESHOLDS.high.toString()).toBe("0.2");
  });

  it("accepts configurable cut-offs", () => {
    const strict = { elevated: fp("0.01"), high: fp("0.02") };
    expect(ok("10", "1000", strict).level).toBe("elevated"); // 1%
    expect(ok("20", "1000", strict).level).toBe("high"); // 2%
    expect(ok("9", "1000", strict).level).toBe("low");
  });

  it.each([
    ["0", "zero"],
    ["-1", "negative"],
    ["-0.0000001", "one stroop below zero"],
  ])(
    "returns a typed error for %s (%s) liquidity instead of dividing",
    (liquidity) => {
      const outcome = liquidityStress(fp("100"), fp(liquidity));
      expect(outcome.ok).toBe(false);
      if (outcome.ok) return;
      expect(outcome.error).toBeInstanceOf(LiquidityStressError);
      expect(outcome.error.code).toBe("non-positive-liquidity");
      expect(isLiquidityStressError(outcome.error)).toBe(true);
    }
  );

  it("returns a typed error for a negative position value", () => {
    const outcome = liquidityStress(fp("-5"), fp("1000"));
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe("negative-position");
  });

  it.each([
    [{ elevated: fp("0"), high: fp("0.2") }],
    [{ elevated: fp("0.2"), high: fp("0.2") }],
    [{ elevated: fp("0.3"), high: fp("0.2") }],
  ])("returns a typed error for inconsistent cut-offs %#", (thresholds) => {
    const outcome = liquidityStress(fp("1"), fp("1000"), thresholds);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe("invalid-thresholds");
  });
});

describe("liquidityStressLevel", () => {
  it("classifies an existing ratio, for example one read back from a run report", () => {
    expect(liquidityStressLevel(fp("0.04"))).toBe("low");
    expect(liquidityStressLevel(fp("0.05"))).toBe("elevated");
    expect(liquidityStressLevel(fp("0.2"))).toBe("high");
  });

  it("throws the typed error for inconsistent cut-offs", () => {
    expect(() =>
      liquidityStressLevel(fp("0.1"), { elevated: fp("0.5"), high: fp("0.1") })
    ).toThrow(LiquidityStressError);
  });

  it("is not confused with other errors", () => {
    expect(isLiquidityStressError(new Error("x"))).toBe(false);
  });
});
