import { describe, expect, it } from "vitest";
import {
  DEFAULT_LIQUIDITY_SHARE_CUTOFFS,
  Decimal,
  checkDepositCapacity,
  evaluateMarketCapacities,
  type LiquidityShareCutoffs,
  type MarketDepthInput,
} from "./index";

const dec = (value: string, scale?: number): Decimal =>
  Decimal.fromString(value, scale);

describe("DEFAULT_LIQUIDITY_SHARE_CUTOFFS", () => {
  it("exposes documented default cut-offs of 5% warning and 20% critical", () => {
    expect(DEFAULT_LIQUIDITY_SHARE_CUTOFFS.warning.eq("0.05")).toBe(true);
    expect(DEFAULT_LIQUIDITY_SHARE_CUTOFFS.critical.eq("0.20")).toBe(true);
    expect(Object.isFrozen(DEFAULT_LIQUIDITY_SHARE_CUTOFFS)).toBe(true);
  });
});

describe("checkDepositCapacity", () => {
  describe("capacity levels with default cut-offs", () => {
    it("classifies a small deposit as fits", () => {
      const outcome = checkDepositCapacity(dec("10000"), dec("1000000"));

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.level).toBe("fits");
      expect(outcome.value.share.eq("0.01")).toBe(true);
      expect(outcome.value.cutoffs.warning.eq("0.05")).toBe(true);
      expect(outcome.value.cutoffs.critical.eq("0.20")).toBe(true);
    });

    it("classifies a zero deposit as fits with zero share", () => {
      const outcome = checkDepositCapacity(Decimal.zero(), dec("500000"));

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.level).toBe("fits");
      expect(outcome.value.share.isZero()).toBe(true);
    });

    it("classifies a moderate deposit as strains", () => {
      const outcome = checkDepositCapacity(dec("100000"), dec("1000000"));

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.level).toBe("strains");
      expect(outcome.value.share.eq("0.10")).toBe(true);
    });

    it("classifies a large deposit as exceeds", () => {
      const outcome = checkDepositCapacity(dec("250000"), dec("1000000"));

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.level).toBe("exceeds");
      expect(outcome.value.share.eq("0.25")).toBe(true);
    });

    it("classifies a deposit larger than market depth as exceeds with share > 1", () => {
      const outcome = checkDepositCapacity(dec("150000"), dec("100000"));

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.level).toBe("exceeds");
      expect(outcome.value.share.eq("1.5")).toBe(true);
    });
  });

  describe("exact boundary values", () => {
    const depth = dec("1000000");

    it("treats share equal to warning cut-off as fits", () => {
      const outcome = checkDepositCapacity(dec("50000"), depth);

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.share.eq("0.05")).toBe(true);
      expect(outcome.value.level).toBe("fits");
    });

    it("treats share one stroop above warning cut-off as strains", () => {
      const outcome = checkDepositCapacity(dec("50000.0000001"), depth);

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.share.gt("0.05")).toBe(true);
      expect(outcome.value.level).toBe("strains");
    });

    it("treats share one stroop below critical cut-off as strains", () => {
      const outcome = checkDepositCapacity(dec("199999.9999999"), depth);

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.share.lt("0.20")).toBe(true);
      expect(outcome.value.level).toBe("strains");
    });

    it("treats share equal to critical cut-off as strains", () => {
      const outcome = checkDepositCapacity(dec("200000"), depth);

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.share.eq("0.20")).toBe(true);
      expect(outcome.value.level).toBe("strains");
    });

    it("treats share one stroop above critical cut-off as exceeds", () => {
      const outcome = checkDepositCapacity(dec("200000.0000001"), depth);

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.share.gt("0.20")).toBe(true);
      expect(outcome.value.level).toBe("exceeds");
    });

    it("classifies exact boundary without rounding drift past 18 decimals", () => {
      // Exact ratio = 0.05 + 1e-22, which would round to 0.05 at scale 18.
      const tinyExcess = new Decimal(5n * 10n ** 20n + 1n, 22);
      const outcome = checkDepositCapacity(tinyExcess, dec("1", 0));

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.level).toBe("strains");
    });
  });

  describe("custom cut-offs", () => {
    it("applies full custom cut-offs", () => {
      const cutoffs: LiquidityShareCutoffs = {
        warning: dec("0.01"),
        critical: dec("0.05"),
      };

      const fits = checkDepositCapacity(dec("1000"), dec("100000"), cutoffs);
      const strains = checkDepositCapacity(dec("5000"), dec("100000"), cutoffs);
      const exceeds = checkDepositCapacity(
        dec("5000.0000001"),
        dec("100000"),
        cutoffs
      );

      expect(fits.ok && fits.value.level).toBe("fits");
      expect(strains.ok && strains.value.level).toBe("strains");
      expect(exceeds.ok && exceeds.value.level).toBe("exceeds");
      if (fits.ok) {
        expect(fits.value.cutoffs.warning.eq("0.01")).toBe(true);
        expect(fits.value.cutoffs.critical.eq("0.05")).toBe(true);
      }
    });

    it("allows overriding warning or critical individually", () => {
      const tightWarning = checkDepositCapacity(dec("3000"), dec("100000"), {
        warning: dec("0.02"),
      });
      expect(tightWarning.ok).toBe(true);
      if (tightWarning.ok) {
        expect(tightWarning.value.level).toBe("strains");
        expect(tightWarning.value.cutoffs.critical.eq("0.20")).toBe(true);
      }

      const wideCritical = checkDepositCapacity(dec("50000"), dec("100000"), {
        critical: dec("1.0"),
      });
      expect(wideCritical.ok).toBe(true);
      if (wideCritical.ok) {
        expect(wideCritical.value.level).toBe("strains");
        expect(wideCritical.value.cutoffs.warning.eq("0.05")).toBe(true);
      }
    });

    it("supports critical cut-off equal to 100% of depth", () => {
      const cutoffs: LiquidityShareCutoffs = {
        warning: dec("0.25"),
        critical: dec("1"),
      };

      const atFullDepth = checkDepositCapacity(
        dec("100000"),
        dec("100000"),
        cutoffs
      );
      const aboveFullDepth = checkDepositCapacity(
        dec("100000.0000001"),
        dec("100000"),
        cutoffs
      );

      expect(atFullDepth.ok && atFullDepth.value.level).toBe("strains");
      expect(aboveFullDepth.ok && aboveFullDepth.value.level).toBe("exceeds");
    });
  });

  describe("fixed-point precision and scale handling", () => {
    it("accepts stroop-scale inputs from on-chain amounts", () => {
      const outcome = checkDepositCapacity(
        Decimal.fromStroops(250_000_000_000n), // 25,000
        Decimal.fromStroops(10_000_000_000_000n) // 1,000,000
      );

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.share.eq("0.025")).toBe(true);
      expect(outcome.value.level).toBe("fits");
    });

    it("preserves small non-zero shares without collapsing to zero at stroop scale", () => {
      const outcome = checkDepositCapacity(dec("1"), dec("100000000"));

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.share.eq("0.00000001")).toBe(true);
      expect(outcome.value.share.isPositive()).toBe(true);
      expect(outcome.value.level).toBe("fits");
    });

    it("handles mixed scales across deposit, depth, and cut-offs", () => {
      const outcome = checkDepositCapacity(dec("1", 0), dec("20.00", 2), {
        warning: dec("0.0500000", 7),
        critical: dec("0.2", 1),
      });

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.share.eq("0.05")).toBe(true);
      expect(outcome.value.level).toBe("fits");
    });

    it("rounds non-terminating shares half-up at scale 18 and widens for finer inputs", () => {
      const recurring = checkDepositCapacity(dec("1"), dec("3"));
      expect(recurring.ok).toBe(true);
      if (recurring.ok) {
        expect(recurring.value.share.scale).toBe(18);
        expect(recurring.value.share.toString()).toBe("0.333333333333333333");
        expect(recurring.value.level).toBe("exceeds");
      }

      const wide = checkDepositCapacity(dec("1", 22), dec("2", 22));
      expect(wide.ok).toBe(true);
      if (wide.ok) {
        expect(wide.value.share.scale).toBe(22);
        expect(wide.value.share.eq("0.5")).toBe(true);
      }
    });
  });

  describe("invalid inputs", () => {
    it("returns a typed error for zero market depth", () => {
      const outcome = checkDepositCapacity(dec("1000"), Decimal.zero());

      expect(outcome.ok).toBe(false);
      if (outcome.ok) return;
      expect(outcome.error.kind).toBe("non-positive-depth");
      if (outcome.error.kind === "non-positive-depth") {
        expect(outcome.error.marketDepth.isZero()).toBe(true);
      }
      expect(outcome.error.message).toMatch(/positive/i);
    });

    it("returns a typed error for negative market depth", () => {
      const depth = dec("-5000");
      const outcome = checkDepositCapacity(dec("1000"), depth);

      expect(outcome.ok).toBe(false);
      if (outcome.ok) return;
      expect(outcome.error.kind).toBe("non-positive-depth");
      if (outcome.error.kind === "non-positive-depth") {
        expect(outcome.error.marketDepth.eq("-5000")).toBe(true);
      }
    });

    it("returns a typed error for negative target deposit", () => {
      const outcome = checkDepositCapacity(dec("-1"), dec("100000"));

      expect(outcome.ok).toBe(false);
      if (outcome.ok) return;
      expect(outcome.error.kind).toBe("negative-deposit");
      if (outcome.error.kind === "negative-deposit") {
        expect(outcome.error.targetDeposit.eq("-1")).toBe(true);
      }
      expect(outcome.error.message).toMatch(/negative/i);
    });

    it("returns a typed error when warning cut-off is zero or negative", () => {
      for (const warning of [Decimal.zero(), dec("-0.01")]) {
        const outcome = checkDepositCapacity(dec("1000"), dec("100000"), {
          warning,
          critical: dec("0.20"),
        });

        expect(outcome.ok).toBe(false);
        if (outcome.ok) return;
        expect(outcome.error.kind).toBe("invalid-cutoffs");
        if (outcome.error.kind === "invalid-cutoffs") {
          expect(outcome.error.cutoffs.warning.eq(warning)).toBe(true);
        }
      }
    });

    it("returns a typed error when critical cut-off is less than or equal to warning", () => {
      for (const critical of [dec("0.05"), dec("0.04")]) {
        const outcome = checkDepositCapacity(dec("1000"), dec("100000"), {
          warning: dec("0.05"),
          critical,
        });

        expect(outcome.ok).toBe(false);
        if (outcome.ok) return;
        expect(outcome.error.kind).toBe("invalid-cutoffs");
        if (outcome.error.kind === "invalid-cutoffs") {
          expect(outcome.error.cutoffs.critical.eq(critical)).toBe(true);
        }
      }
    });

    it("rejects partial overrides that violate warning < critical against defaults", () => {
      const aboveDefaultCritical = checkDepositCapacity(
        dec("1000"),
        dec("100000"),
        { warning: dec("0.25") }
      );
      expect(aboveDefaultCritical.ok).toBe(false);
      if (!aboveDefaultCritical.ok) {
        expect(aboveDefaultCritical.error.kind).toBe("invalid-cutoffs");
      }

      const equalDefaultWarning = checkDepositCapacity(
        dec("1000"),
        dec("100000"),
        { critical: dec("0.05") }
      );
      expect(equalDefaultWarning.ok).toBe(false);
      if (!equalDefaultWarning.ok) {
        expect(equalDefaultWarning.error.kind).toBe("invalid-cutoffs");
      }
    });
  });
});

describe("evaluateMarketCapacities", () => {
  interface MarketRow extends MarketDepthInput {
    readonly asset: string;
    readonly advertisedApy: Decimal;
  }

  it("enriches market comparison entries with capacity outcomes while preserving fields and order", () => {
    const markets: readonly MarketRow[] = [
      {
        marketId: "deep-pool",
        marketDepth: dec("10000000"),
        asset: "USDC",
        advertisedApy: dec("0.04"),
      },
      {
        marketId: "mid-pool",
        marketDepth: dec("1000000"),
        asset: "USDC",
        advertisedApy: dec("0.055"),
      },
      {
        marketId: "thin-pool",
        marketDepth: dec("200000"),
        asset: "USDC",
        advertisedApy: dec("0.08"),
      },
    ];

    const comparison = evaluateMarketCapacities(markets, dec("100000"));

    expect(comparison).toHaveLength(3);
    expect(comparison.map((entry) => entry.marketId)).toEqual([
      "deep-pool",
      "mid-pool",
      "thin-pool",
    ]);
    expect(comparison[0]?.asset).toBe("USDC");
    expect(comparison[0]?.advertisedApy.eq("0.04")).toBe(true);

    expect(
      comparison[0]?.capacity.ok && comparison[0].capacity.value.level
    ).toBe("fits");
    expect(
      comparison[0]?.capacity.ok &&
        comparison[0].capacity.value.share.eq("0.01")
    ).toBe(true);

    expect(
      comparison[1]?.capacity.ok && comparison[1].capacity.value.level
    ).toBe("strains");
    expect(
      comparison[1]?.capacity.ok &&
        comparison[1].capacity.value.share.eq("0.10")
    ).toBe(true);

    expect(
      comparison[2]?.capacity.ok && comparison[2].capacity.value.level
    ).toBe("exceeds");
    expect(
      comparison[2]?.capacity.ok &&
        comparison[2].capacity.value.share.eq("0.50")
    ).toBe(true);

    // Input array and entries remain untouched.
    expect("capacity" in markets[0]!).toBe(false);
  });

  it("isolates invalid market depth errors per market without failing healthy rows", () => {
    const markets: readonly MarketDepthInput[] = [
      { marketId: "drained-pool", marketDepth: Decimal.zero() },
      { marketId: "healthy-pool", marketDepth: dec("1000000") },
    ];

    const comparison = evaluateMarketCapacities(markets, dec("25000"));

    expect(comparison[0]?.capacity.ok).toBe(false);
    if (comparison[0] && !comparison[0].capacity.ok) {
      expect(comparison[0].capacity.error.kind).toBe("non-positive-depth");
    }

    expect(comparison[1]?.capacity.ok).toBe(true);
    if (comparison[1]?.capacity.ok) {
      expect(comparison[1].capacity.value.level).toBe("fits");
      expect(comparison[1].capacity.value.share.eq("0.025")).toBe(true);
    }
  });

  it("applies custom cut-offs uniformly across all markets", () => {
    const markets: readonly MarketDepthInput[] = [
      { marketId: "pool-a", marketDepth: dec("1000000") },
      { marketId: "pool-b", marketDepth: dec("500000") },
    ];

    const comparison = evaluateMarketCapacities(markets, dec("20000"), {
      warning: dec("0.01"),
      critical: dec("0.03"),
    });

    expect(
      comparison[0]?.capacity.ok && comparison[0].capacity.value.level
    ).toBe("strains");
    expect(
      comparison[1]?.capacity.ok && comparison[1].capacity.value.level
    ).toBe("exceeds");
  });

  it("returns an empty array for an empty market list", () => {
    expect(evaluateMarketCapacities([], dec("10000"))).toEqual([]);
  });
});
