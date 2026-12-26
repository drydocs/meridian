import { describe, it, expect } from "vitest";
import {
  validateComposition,
  enforceReject,
  enforceClamp,
  CompositionConstraintError,
  isCompositionConstraintError,
  type MemberView,
} from "./constraint-engine";
import { FixedPointDecimal, UnknownAssetError } from "../types";
import type { AssetSymbol } from "../types";
import type { PortfolioView, PositionView } from "../strategy";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const D = (v: string) => FixedPointDecimal.fromString(v);
const USDC: AssetSymbol = "USDC";
const EURC: AssetSymbol = "EURC";

function makePortfolio(
  cash: string,
  positions: Array<{ asset: AssetSymbol; size: string; memberId?: string }>
): PortfolioView {
  const posViews: PositionView[] = positions.map((p) => ({
    asset: p.asset,
    size: D(p.size),
    basis: D("0"),
    ...(p.memberId === undefined ? {} : { memberId: p.memberId }),
  }));

  return {
    cash: D(cash),
    getPosition(asset: AssetSymbol) {
      return posViews.find((p) => p.asset === asset);
    },
    positions() {
      return posViews;
    },
    totalValue(prices: ReadonlyMap<AssetSymbol, FixedPointDecimal>) {
      let total = D(cash);
      for (const pos of posViews) {
        const price = prices.get(pos.asset) ?? D("0");
        total = total.add(pos.size.mul(price));
      }
      return total;
    },
  };
}

function makeMember(
  id: string,
  cash: string,
  positions: Array<{ asset: AssetSymbol; size: string }>
): MemberView {
  const posViews: PositionView[] = positions.map((p) => ({
    asset: p.asset,
    size: D(p.size),
    basis: D("0"),
    memberId: id,
  }));
  const portfolio: PortfolioView = {
    cash: D(cash),
    getPosition(asset: AssetSymbol) {
      return posViews.find((p) => p.asset === asset);
    },
    positions() {
      return posViews;
    },
    totalValue(prices: ReadonlyMap<AssetSymbol, FixedPointDecimal>) {
      let total = D(cash);
      for (const pos of posViews) {
        const price = prices.get(pos.asset) ?? D("0");
        total = total.add(pos.size.mul(price));
      }
      return total;
    },
  };
  return { id, portfolio };
}

const PRICES: ReadonlyMap<AssetSymbol, FixedPointDecimal> = new Map([
  [USDC, D("1")],
  [EURC, D("1")],
]);

// ---------------------------------------------------------------------------
// validateComposition – member-count
// ---------------------------------------------------------------------------

describe("validateComposition – member-count", () => {
  it("passes when member count is within limit", () => {
    const members = [makeMember("a", "100", []), makeMember("b", "100", [])];
    const portfolio = makePortfolio("200", []);
    const result = validateComposition(
      { maxMemberCount: 3 },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(true);
    expect(result.violations).toHaveLength(0);
  });

  it("flags a violation when member count exceeds limit", () => {
    const members = [
      makeMember("a", "100", []),
      makeMember("b", "100", []),
      makeMember("c", "100", []),
    ];
    const portfolio = makePortfolio("300", []);
    const result = validateComposition(
      { maxMemberCount: 2 },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(false);
    const v = result.violations[0];
    expect(v?.kind).toBe("member-count");
    if (v?.kind === "member-count") {
      expect(v.actual).toBe(3);
      expect(v.limit).toBe(2);
    }
  });
});

// ---------------------------------------------------------------------------
// validateComposition – member-weight
// ---------------------------------------------------------------------------

describe("validateComposition – member-weight", () => {
  it("passes when all members are within the weight limit", () => {
    const members = [
      makeMember("a", "0", [{ asset: USDC, size: "500" }]),
      makeMember("b", "0", [{ asset: USDC, size: "500" }]),
    ];
    const portfolio = makePortfolio("0", [{ asset: USDC, size: "1000" }]);
    const result = validateComposition(
      { maxMemberWeight: D("0.6") },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(true);
  });

  it("flags the offending member when its weight exceeds the limit", () => {
    const members = [
      makeMember("heavy", "0", [{ asset: USDC, size: "800" }]),
      makeMember("light", "0", [{ asset: USDC, size: "200" }]),
    ];
    const portfolio = makePortfolio("0", [{ asset: USDC, size: "1000" }]);
    const result = validateComposition(
      { maxMemberWeight: D("0.7") },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(false);
    const v = result.violations[0];
    expect(v?.kind).toBe("member-weight");
    if (v?.kind === "member-weight") {
      expect(v.memberId).toBe("heavy");
      expect(v.limit.toString()).toBe("0.7");
    }
  });
});

// ---------------------------------------------------------------------------
// validateComposition – aggregate-exposure
// ---------------------------------------------------------------------------

describe("validateComposition – aggregate-exposure", () => {
  it("passes when aggregate exposure per asset is within limit", () => {
    const members = [
      makeMember("a", "0", [{ asset: USDC, size: "300" }]),
      makeMember("b", "0", [{ asset: USDC, size: "200" }]),
    ];
    const portfolio = makePortfolio("500", [{ asset: USDC, size: "500" }]);
    // total value = 500 cash + 500 USDC = 1000
    // aggregate USDC exposure = (300 + 200) / 1000 = 0.5
    const result = validateComposition(
      { maxAggregateExposure: D("0.6") },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(true);
  });

  it("detects aggregate exposure across members that no single member shows", () => {
    // Each member alone looks fine (30% each), but together they're at 60%.
    const members = [
      makeMember("a", "0", [{ asset: USDC, size: "300" }]),
      makeMember("b", "0", [{ asset: USDC, size: "300" }]),
    ];
    const portfolio = makePortfolio("400", [{ asset: USDC, size: "600" }]);
    // total value = 400 + 600 = 1000, aggregate USDC = 600/1000 = 0.6
    const result = validateComposition(
      { maxAggregateExposure: D("0.5") },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(false);
    const v = result.violations[0];
    expect(v?.kind).toBe("aggregate-exposure");
    if (v?.kind === "aggregate-exposure") {
      expect(v.asset).toBe(USDC);
      expect(v.limit.toString()).toBe("0.5");
    }
  });

  it("reports each asset that breaches the limit independently", () => {
    const members = [
      makeMember("a", "0", [
        { asset: USDC, size: "600" },
        { asset: EURC, size: "600" },
      ]),
    ];
    const portfolio = makePortfolio("0", [
      { asset: USDC, size: "600" },
      { asset: EURC, size: "600" },
    ]);
    // total = 1200, each asset = 600/1200 = 0.5 → both exceed 0.4
    const result = validateComposition(
      { maxAggregateExposure: D("0.4") },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(false);
    const kinds = result.violations.map((v) => v.kind);
    expect(kinds.filter((k) => k === "aggregate-exposure")).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// validateComposition – cash-buffer
// ---------------------------------------------------------------------------

describe("validateComposition – cash-buffer", () => {
  it("passes when cash buffer meets the minimum", () => {
    const members = [makeMember("a", "200", [{ asset: USDC, size: "800" }])];
    const portfolio = makePortfolio("200", [{ asset: USDC, size: "800" }]);
    // total = 1000, cash = 200, buffer = 0.2
    const result = validateComposition(
      { minCashBuffer: D("0.1") },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(true);
  });

  it("flags a violation when cash buffer falls below minimum", () => {
    const members = [makeMember("a", "50", [{ asset: USDC, size: "950" }])];
    const portfolio = makePortfolio("50", [{ asset: USDC, size: "950" }]);
    const orders = [{ asset: USDC, size: D("10") }];
    // total = 1000, projected cash = 40, buffer = 0.04 < 0.1
    const result = validateComposition(
      { minCashBuffer: D("0.1") },
      members,
      portfolio,
      PRICES,
      orders
    );
    expect(result.valid).toBe(false);
    const v = result.violations[0];
    expect(v?.kind).toBe("cash-buffer");
    if (v?.kind === "cash-buffer") {
      expect(v.limit.toString()).toBe("0.1");
    }
    expect(() => enforceReject(result)).toThrow(/cash buffer/);
  });
});

describe("validateComposition – member-weight orders", () => {
  it("counts proposed orders toward the member's weight", () => {
    const members = [
      makeMember("heavy", "1000", []),
      makeMember("light", "1000", []),
    ];
    const portfolio = makePortfolio("1000", []);
    const result = validateComposition(
      { maxMemberWeight: D("0.7") },
      members,
      portfolio,
      PRICES,
      [{ asset: USDC, size: D("800"), memberId: "heavy" }]
    );

    expect(result.valid).toBe(false);
    expect(result.violations[0]?.kind).toBe("member-weight");
  });

  it("rejects non-positive prices before computing weights", () => {
    const members = [makeMember("a", "0", [{ asset: USDC, size: "100" }])];
    const portfolio = makePortfolio("1000", []);

    expect(() =>
      validateComposition(
        { maxMemberWeight: D("0.5") },
        members,
        portfolio,
        new Map([[USDC, D("0")]])
      )
    ).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------------------
// enforceReject
// ---------------------------------------------------------------------------

describe("enforceReject", () => {
  it("does nothing when the composition is valid", () => {
    expect(() => enforceReject({ valid: true, violations: [] })).not.toThrow();
  });

  it("throws a CompositionConstraintError naming the violated constraint", () => {
    const members = [
      makeMember("a", "0", [{ asset: USDC, size: "300" }]),
      makeMember("b", "0", [{ asset: USDC, size: "300" }]),
    ];
    const portfolio = makePortfolio("400", [{ asset: USDC, size: "600" }]);
    const result = validateComposition(
      { maxAggregateExposure: D("0.5") },
      members,
      portfolio,
      PRICES
    );

    expect(() => enforceReject(result)).toThrow(CompositionConstraintError);

    try {
      enforceReject(result);
    } catch (error) {
      expect(isCompositionConstraintError(error)).toBe(true);
      if (isCompositionConstraintError(error)) {
        expect(error.reason).toBe("constraint-violated");
        expect(error.violations.length).toBeGreaterThan(0);
        expect(error.message).toContain("USDC");
      }
    }
  });

  it("includes all violations in the thrown error", () => {
    const members = [
      makeMember("heavy", "0", [{ asset: USDC, size: "900" }]),
      makeMember("light", "0", [{ asset: USDC, size: "100" }]),
    ];
    const portfolio = makePortfolio("0", [{ asset: USDC, size: "1000" }]);
    const result = validateComposition(
      { maxMemberWeight: D("0.5"), maxAggregateExposure: D("0.5") },
      members,
      portfolio,
      PRICES
    );

    try {
      enforceReject(result);
    } catch (error) {
      if (isCompositionConstraintError(error)) {
        expect(error.violations.length).toBeGreaterThanOrEqual(2);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// enforceClamp
// ---------------------------------------------------------------------------

describe("enforceClamp", () => {
  it("refuses to clamp when total value is non-positive", () => {
    const result = {
      valid: false,
      violations: [
        {
          kind: "aggregate-exposure" as const,
          asset: USDC,
          actual: D("1"),
          limit: D("0.5"),
        },
      ],
    };

    expect(() =>
      enforceClamp(result, [], PRICES, D("0"), makePortfolio("0", []))
    ).toThrow(CompositionConstraintError);
  });

  it("returns orders unchanged when the composition is valid", () => {
    const orders = [{ asset: USDC, size: D("100") }];
    const portfolio = makePortfolio("900", [{ asset: USDC, size: "100" }]);
    const result = enforceClamp(
      { valid: true, violations: [] },
      orders,
      PRICES,
      D("1000"),
      portfolio
    );
    expect(result.orders).toHaveLength(1);
    expect(result.orders[0]?.size.toString()).toBe("100");
    expect(result.clampedViolations).toHaveLength(0);
  });

  it("scales down the increasing orders to the available exposure", () => {
    // current exposure 300, total value 1000, limit 60% -> target 600
    // proposed buy 400 would reach 700, so clamp it to 300
    const orders = [{ asset: USDC, size: D("400") }];
    const members = [makeMember("a", "0", [{ asset: USDC, size: "300" }])];
    const portfolio = makePortfolio("700", [{ asset: USDC, size: "300" }]);
    const validationResult = validateComposition(
      { maxAggregateExposure: D("0.6") },
      members,
      portfolio,
      PRICES,
      orders
    );
    expect(validationResult.valid).toBe(false);

    const clampResult = enforceClamp(
      validationResult,
      orders,
      PRICES,
      D("1000"),
      portfolio
    );

    expect(clampResult.orders[0]?.size.toString()).toBe("300");
    expect(clampResult.clampedViolations).toHaveLength(1);
    expect(clampResult.clampedViolations[0]?.kind).toBe("aggregate-exposure");
    const postTrade = D("300").add(clampResult.orders[0]!.size);
    expect(postTrade.toString()).toBe("600");
  });

  it("throws when a non-order violation cannot be fixed by clamping", () => {
    const members = [
      makeMember("a", "100", []),
      makeMember("b", "100", []),
      makeMember("c", "100", []),
    ];
    const portfolio = makePortfolio("300", []);
    const result = validateComposition(
      { maxMemberCount: 2 },
      members,
      portfolio,
      PRICES
    );

    const orders = [{ asset: USDC, size: D("50") }];
    expect(() =>
      enforceClamp(result, orders, PRICES, D("300"), portfolio)
    ).toThrow(CompositionConstraintError);
  });

  it("throws when existing exposure already breaches the limit", () => {
    const orders = [{ asset: USDC, size: D("100") }];
    const members = [makeMember("a", "0", [{ asset: USDC, size: "600" }])];
    const portfolio = makePortfolio("400", [{ asset: USDC, size: "600" }]);
    const result = validateComposition(
      { maxAggregateExposure: D("0.5") },
      members,
      portfolio,
      PRICES,
      orders
    );

    expect(() =>
      enforceClamp(result, orders, PRICES, D("1000"), portfolio)
    ).toThrow(/current exposure already breaches/);
  });
});

// ---------------------------------------------------------------------------
// Invalid constraint definitions
// ---------------------------------------------------------------------------

describe("invalid constraint definitions", () => {
  const members = [makeMember("a", "100", [])];
  const portfolio = makePortfolio("100", []);

  it("throws when maxMemberWeight is zero", () => {
    expect(() =>
      validateComposition(
        { maxMemberWeight: D("0") },
        members,
        portfolio,
        PRICES
      )
    ).toThrow(CompositionConstraintError);
  });

  it("throws when maxMemberWeight exceeds 1", () => {
    expect(() =>
      validateComposition(
        { maxMemberWeight: D("1.0000001") },
        members,
        portfolio,
        PRICES
      )
    ).toThrow(CompositionConstraintError);
  });

  it("throws when maxAggregateExposure is zero", () => {
    expect(() =>
      validateComposition(
        { maxAggregateExposure: D("0") },
        members,
        portfolio,
        PRICES
      )
    ).toThrow(CompositionConstraintError);
  });

  it("throws when maxMemberCount is less than 1", () => {
    expect(() =>
      validateComposition({ maxMemberCount: 0 }, members, portfolio, PRICES)
    ).toThrow(CompositionConstraintError);
  });

  it("throws when minCashBuffer is negative", () => {
    expect(() =>
      validateComposition(
        { minCashBuffer: D("-0.1") },
        members,
        portfolio,
        PRICES
      )
    ).toThrow(CompositionConstraintError);
  });

  it("throws when minCashBuffer equals 1", () => {
    expect(() =>
      validateComposition({ minCashBuffer: D("1") }, members, portfolio, PRICES)
    ).toThrow(CompositionConstraintError);
  });

  it("isCompositionConstraintError returns false for unrelated errors", () => {
    expect(isCompositionConstraintError(new RangeError("nope"))).toBe(false);
    expect(isCompositionConstraintError("not an error")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Edge cases
// ---------------------------------------------------------------------------

describe("edge cases", () => {
  it("skips weight and exposure checks when total value is zero", () => {
    const members = [makeMember("a", "0", [])];
    const portfolio = makePortfolio("0", []);
    const result = validateComposition(
      { maxMemberWeight: D("0.5"), maxAggregateExposure: D("0.5") },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(true);
  });

  it("returns valid when no constraints are defined", () => {
    const members = [makeMember("a", "0", [{ asset: USDC, size: "1000" }])];
    const portfolio = makePortfolio("0", [{ asset: USDC, size: "1000" }]);
    const result = validateComposition({}, members, portfolio, PRICES);
    expect(result.valid).toBe(true);
    expect(result.violations).toHaveLength(0);
  });

  it("throws when a held asset has no price", () => {
    const noPrices: ReadonlyMap<AssetSymbol, FixedPointDecimal> = new Map([
      [USDC, D("1")],
      // EURC has no price
    ]);
    const members = [makeMember("a", "0", [{ asset: EURC, size: "1000" }])];
    const portfolio = makePortfolio("1000", [{ asset: EURC, size: "1000" }]);

    expect(() =>
      validateComposition(
        { maxAggregateExposure: D("0.1") },
        members,
        portfolio,
        noPrices
      )
    ).toThrow(UnknownAssetError);
  });
});

// ---------------------------------------------------------------------------
// validateComposition – per-member risk budgets
// ---------------------------------------------------------------------------

describe("validateComposition – member-volatility", () => {
  it("passes when annualized volatility is within limit", () => {
    const members: MemberView[] = [
      {
        ...makeMember("calm", "500", []),
        returns: [D("0.01"), D("-0.01")],
      },
    ];
    const portfolio = makePortfolio("500", []);
    // stdev = 0.01, periodsPerYear = 4 -> annualized = 0.02
    const result = validateComposition(
      { maxVolatility: D("0.02"), periodsPerYear: 4 },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(true);
    expect(result.violations).toHaveLength(0);
  });

  it("skips volatility check when fewer than two returns exist", () => {
    const members: MemberView[] = [
      { ...makeMember("new", "500", []), returns: [D("0.5")] },
      makeMember("empty", "500", []),
    ];
    const portfolio = makePortfolio("1000", []);
    const result = validateComposition(
      { maxVolatility: D("0.01") },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(true);
  });

  it("flags the offending member and reports member, metric, actual, and limit", () => {
    const members: MemberView[] = [
      {
        ...makeMember("calm", "500", []),
        returns: [D("0.001"), D("0.001")],
      },
      {
        ...makeMember("wild", "500", []),
        returns: [D("0.02"), D("-0.02")],
      },
    ];
    const portfolio = makePortfolio("1000", []);
    // wild: stdev = 0.02, sqrt(365) = 19.1049731745... -> ~0.3820995
    const result = validateComposition(
      { maxVolatility: D("0.2") },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(false);
    expect(result.violations).toHaveLength(1);
    const v = result.violations[0];
    expect(v?.kind).toBe("member-volatility");
    if (v?.kind === "member-volatility") {
      expect(v.memberId).toBe("wild");
      expect(v.actual.toString()).toBe("0.3820995");
      expect(v.limit.toString()).toBe("0.2");
    }
    expect(() => enforceReject(result)).toThrow(
      /member "wild" volatility 0\.3820995 exceeds limit 0\.2/
    );
  });

  it("derives returns from equitySeries when returns are omitted", () => {
    const members: MemberView[] = [
      {
        ...makeMember("derived", "500", []),
        // returns: [0.1, -0.1] -> stdev = 0.1, * sqrt(4) = 0.2
        equitySeries: [D("100"), D("110"), D("99")],
      },
    ];
    const portfolio = makePortfolio("500", []);
    const result = validateComposition(
      { maxVolatility: D("0.15"), periodsPerYear: 4 },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(false);
    const v = result.violations[0];
    expect(v?.kind).toBe("member-volatility");
    if (v?.kind === "member-volatility") {
      expect(v.memberId).toBe("derived");
      expect(v.actual.toString()).toBe("0.2");
    }
  });
});

describe("validateComposition – member-drawdown", () => {
  it("passes for a monotonic equity series", () => {
    const members: MemberView[] = [
      {
        ...makeMember("steady", "500", []),
        equitySeries: [D("100"), D("110"), D("120")],
      },
    ];
    const portfolio = makePortfolio("500", []);
    const result = validateComposition(
      { maxDrawdown: D("0") },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(true);
  });

  it("flags peak-to-trough decline from equitySeries", () => {
    const members: MemberView[] = [
      {
        ...makeMember("dip", "500", []),
        equitySeries: [D("100"), D("120"), D("90"), D("110")],
      },
    ];
    const portfolio = makePortfolio("500", []);
    // peak 120 -> trough 90 => drawdown = 0.25
    const result = validateComposition(
      { maxDrawdown: D("0.2") },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(false);
    const v = result.violations[0];
    expect(v?.kind).toBe("member-drawdown");
    if (v?.kind === "member-drawdown") {
      expect(v.memberId).toBe("dip");
      expect(v.actual.toString()).toBe("0.25");
      expect(v.limit.toString()).toBe("0.2");
    }
    expect(() => enforceReject(result)).toThrow(
      /member "dip" drawdown 0\.25 exceeds limit 0\.2/
    );
  });

  it("computes drawdown from returns when equitySeries is omitted", () => {
    const members: MemberView[] = [
      {
        ...makeMember("from-returns", "500", []),
        returns: [D("0.2"), D("-0.25"), D("0.1")],
      },
    ];
    const portfolio = makePortfolio("500", []);
    // 1 -> 1.2 -> 0.9 => drawdown = 0.25
    const result = validateComposition(
      { maxDrawdown: D("0.2") },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(false);
    const v = result.violations[0];
    expect(v?.kind).toBe("member-drawdown");
    if (v?.kind === "member-drawdown") {
      expect(v.memberId).toBe("from-returns");
      expect(v.actual.toString()).toBe("0.25");
    }
  });
});

describe("validateComposition – member-leverage", () => {
  it("passes when gross exposure divided by member equity is within limit", () => {
    const members: MemberView[] = [
      {
        ...makeMember("spot", "0", [{ asset: USDC, size: "500" }]),
        equity: D("500"),
      },
    ];
    const portfolio = makePortfolio("500", [{ asset: USDC, size: "500" }]);
    const result = validateComposition(
      { maxLeverage: D("1") },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(true);
  });

  it("flags member leverage including proposed orders and short positions", () => {
    const members: MemberView[] = [
      {
        ...makeMember("levered", "0", [{ asset: USDC, size: "-400" }]),
        equity: D("500"),
      },
    ];
    const portfolio = makePortfolio("500", [{ asset: USDC, size: "-400" }]);
    // adding -350 makes gross exposure 750 on equity 500 -> leverage 1.5
    const result = validateComposition(
      { maxLeverage: D("1.2") },
      members,
      portfolio,
      PRICES,
      [{ asset: USDC, size: D("-350"), memberId: "levered" }]
    );
    expect(result.valid).toBe(false);
    const v = result.violations[0];
    expect(v?.kind).toBe("member-leverage");
    if (v?.kind === "member-leverage") {
      expect(v.memberId).toBe("levered");
      expect(v.actual.toString()).toBe("1.5");
      expect(v.limit.toString()).toBe("1.2");
    }
    expect(() => enforceReject(result)).toThrow(
      /member "levered" leverage 1\.5 exceeds limit 1\.2/
    );
  });

  it("falls back to member portfolio totalValue when equity is omitted", () => {
    const members = [
      makeMember("margin", "-500", [{ asset: USDC, size: "1000" }]),
    ];
    const portfolio = makePortfolio("0", [{ asset: USDC, size: "1000" }]);
    // member totalValue = -500 + 1000 = 500, gross = 1000 -> leverage 2
    const result = validateComposition(
      { maxLeverage: D("1.5") },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(false);
    const v = result.violations[0];
    expect(v?.kind).toBe("member-leverage");
    if (v?.kind === "member-leverage") {
      expect(v.actual.toString()).toBe("2");
    }
  });

  it("skips leverage check when gross exposure is zero or equity is non-positive", () => {
    const members: MemberView[] = [
      { ...makeMember("flat", "0", []), equity: D("0") },
      {
        ...makeMember("underwater", "0", [{ asset: USDC, size: "100" }]),
        equity: D("-10"),
      },
    ];
    const portfolio = makePortfolio("500", [{ asset: USDC, size: "100" }]);
    const result = validateComposition(
      { maxLeverage: D("1") },
      members,
      portfolio,
      PRICES
    );
    expect(result.valid).toBe(true);
  });
});

describe("enforceClamp – unclampable risk budgets", () => {
  it.each([
    {
      label: "member-volatility",
      constraints: { maxVolatility: D("0.1") },
      member: {
        ...makeMember("vol", "500", []),
        returns: [D("0.05"), D("-0.05")],
      },
      pattern:
        /cannot clamp member-volatility violation.*member "vol" volatility/,
    },
    {
      label: "member-drawdown",
      constraints: { maxDrawdown: D("0.1") },
      member: {
        ...makeMember("dd", "500", []),
        equitySeries: [D("100"), D("80")],
      },
      pattern: /cannot clamp member-drawdown violation.*member "dd" drawdown/,
    },
    {
      label: "member-leverage",
      constraints: { maxLeverage: D("1") },
      member: {
        ...makeMember("lev", "0", [{ asset: USDC, size: "1000" }]),
        equity: D("500"),
      },
      pattern: /cannot clamp member-leverage violation.*member "lev" leverage/,
    },
  ])(
    "rejects $label violation in clamp mode",
    ({ constraints, member, pattern }) => {
      const portfolio = makePortfolio("500", []);
      const result = validateComposition(
        constraints,
        [member],
        portfolio,
        PRICES
      );
      expect(result.valid).toBe(false);

      try {
        enforceClamp(
          result,
          [{ asset: USDC, size: D("10"), memberId: member.id }],
          PRICES,
          D("500"),
          portfolio
        );
        expect.unreachable("expected enforceClamp to throw");
      } catch (error) {
        expect(isCompositionConstraintError(error)).toBe(true);
        if (isCompositionConstraintError(error)) {
          expect(error.reason).toBe("constraint-violated");
          expect(error.message).toMatch(pattern);
          expect(error.violations).toHaveLength(1);
        }
      }
    }
  );
});

describe("invalid risk-budget definitions", () => {
  const members = [makeMember("a", "100", [])];
  const portfolio = makePortfolio("100", []);

  it("throws when maxVolatility is zero or negative", () => {
    expect(() =>
      validateComposition({ maxVolatility: D("0") }, members, portfolio, PRICES)
    ).toThrow(CompositionConstraintError);
    expect(() =>
      validateComposition(
        { maxVolatility: D("-0.2") },
        members,
        portfolio,
        PRICES
      )
    ).toThrow(CompositionConstraintError);
  });

  it("throws when maxDrawdown is outside [0, 1]", () => {
    expect(() =>
      validateComposition(
        { maxDrawdown: D("-0.01") },
        members,
        portfolio,
        PRICES
      )
    ).toThrow(CompositionConstraintError);
    expect(() =>
      validateComposition({ maxDrawdown: D("1.1") }, members, portfolio, PRICES)
    ).toThrow(CompositionConstraintError);
  });

  it("throws when maxLeverage is zero or negative", () => {
    expect(() =>
      validateComposition({ maxLeverage: D("0") }, members, portfolio, PRICES)
    ).toThrow(CompositionConstraintError);
    expect(() =>
      validateComposition({ maxLeverage: D("-2") }, members, portfolio, PRICES)
    ).toThrow(CompositionConstraintError);
  });

  it("throws when periodsPerYear is not positive and finite", () => {
    expect(() =>
      validateComposition({ periodsPerYear: 0 }, members, portfolio, PRICES)
    ).toThrow(CompositionConstraintError);
    expect(() =>
      validateComposition(
        { periodsPerYear: Number.NaN },
        members,
        portfolio,
        PRICES
      )
    ).toThrow(CompositionConstraintError);
    expect(() =>
      validateComposition(
        { periodsPerYear: Number.POSITIVE_INFINITY },
        members,
        portfolio,
        PRICES
      )
    ).toThrow(CompositionConstraintError);
  });
});
