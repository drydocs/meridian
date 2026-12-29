import { describe, expect, it } from "vitest";

import { ONE_DAY_MS, ONE_HOUR_MS } from "../clock";
import { Decimal } from "../decimal";
import { BacktestPriceFeed } from "../feeds";
import {
  parseScenario,
  scenarioCostSchedule,
  toIsoInstant,
} from "../scenario";
import type { Scenario } from "../scenario";
import type {
  Order,
  Strategy,
  StrategyContext,
  StrategyInitParams,
} from "../strategy";
import { FixedPointDecimal } from "../types";
import type { AssetSymbol } from "../types";
import { WalkForwardConfigError, runWalkForward } from "./walk-forward";
import type { StrategyParams } from "./walk-forward";

const USDC: AssetSymbol = "USDC";
const BASE_START_MS = Date.parse("2025-01-01T00:00:00Z");

interface AllocatorConfig {
  readonly asset: AssetSymbol;
  readonly allocation: FixedPointDecimal;
}

/**
 * Deterministic test strategy that deploys `allocation * startingCapital` into
 * `asset` on the first rebalance and liquidates the full position at close.
 */
class FixedAllocationStrategy implements Strategy<AllocatorConfig> {
  readonly name = "fixed-allocation";
  #asset: AssetSymbol = USDC;
  #allocation: FixedPointDecimal = FixedPointDecimal.fromString("1");
  #capital: FixedPointDecimal = FixedPointDecimal.fromStroops(0n);
  #entered = false;

  init(params: StrategyInitParams<AllocatorConfig>): void {
    this.#asset = params.config.asset;
    this.#allocation = params.config.allocation;
    this.#capital = params.startingCapital;
    this.#entered = false;
  }

  step(_context: StrategyContext): void {
    void _context;
  }

  rebalance(context: StrategyContext): readonly Order[] {
    if (this.#entered) return [];
    const price = context.market.prices.get(this.#asset);
    if (!price || price.toStroops() <= 0n) return [];
    const spend = this.#capital.mul(this.#allocation);
    const size = spend.div(price);
    this.#entered = true;
    return size.toStroops() > 0n ? [{ asset: this.#asset, size }] : [];
  }

  close(context: StrategyContext): readonly Order[] {
    const position = context.portfolio
      .positions()
      .find((entry) => entry.asset === this.#asset);
    if (!position || position.size.toStroops() === 0n) return [];
    return [
      {
        asset: this.#asset,
        size: FixedPointDecimal.fromStroops(-position.size.toStroops()),
      },
    ];
  }
}

function makeScenario(days: number, step = "P1D"): Scenario {
  return parseScenario({
    window: {
      start: toIsoInstant(BASE_START_MS),
      end: toIsoInstant(BASE_START_MS + days * ONE_DAY_MS),
      step,
    },
    assets: [USDC],
    source: { price: "horizon", rate: "blend" },
    startingCapital: "1000",
    strategy: {
      id: "fixed-allocation",
      version: "1.0.0",
      params: { asset: USDC, allocation: "1" },
    },
    seed: "walk-forward-test",
  });
}

function makeDailyFeed(prices: readonly string[]): BacktestPriceFeed {
  return BacktestPriceFeed.create({
    USDC: prices.map((price, day) => ({
      timestamp: BASE_START_MS + day * ONE_DAY_MS,
      price,
    })),
  });
}

function mapAllocator(params: StrategyParams): AllocatorConfig {
  return {
    asset: (params.asset ?? USDC) as AssetSymbol,
    allocation: FixedPointDecimal.fromString(params.allocation ?? "1"),
  };
}

describe("runWalkForward", () => {
  it("splits an evenly divisible window into rolling non-overlapping train/test folds", () => {
    // 10-day window, train = 4 days, test = 2 days -> 3 folds:
    // Fold 0: train [0..4], test [4..6]
    // Fold 1: train [2..6], test [6..8]
    // Fold 2: train [4..8], test [8..10]
    const scenario = makeScenario(10);
    const prices = makeDailyFeed([
      "100",
      "100",
      "100",
      "100",
      "100",
      "105",
      "110",
      "110",
      "120",
      "120",
      "120",
    ]);

    const seenInSampleWindows: Array<{ start: string; end: string }> = [];
    const result = runWalkForward({
      scenario,
      trainDuration: "P4D",
      testDuration: "P2D",
      prices,
      strategy: () => new FixedAllocationStrategy(),
      mapParams: mapAllocator,
      selectParams: (inSample) => {
        seenInSampleWindows.push({
          start: inSample.window.start,
          end: inSample.window.end,
        });
        // Deterministic selector: allocate 100% on fold 0, 50% on fold 1, 100% on fold 2
        const allocation = seenInSampleWindows.length === 2 ? "0.5" : "1";
        return { asset: USDC, allocation };
      },
    });

    expect(result.folds).toHaveLength(3);
    expect(result.aggregate.foldCount).toBe(3);

    const expectedBounds = [
      { trainStart: 0, trainEnd: 4, testStart: 4, testEnd: 6 },
      { trainStart: 2, trainEnd: 6, testStart: 6, testEnd: 8 },
      { trainStart: 4, trainEnd: 8, testStart: 8, testEnd: 10 },
    ];

    for (let i = 0; i < expectedBounds.length; i++) {
      const fold = result.folds[i]!;
      const expected = expectedBounds[i]!;

      expect(fold.index).toBe(i);
      expect(fold.trainWindow.startMs).toBe(
        BASE_START_MS + expected.trainStart * ONE_DAY_MS
      );
      expect(fold.trainWindow.endMs).toBe(
        BASE_START_MS + expected.trainEnd * ONE_DAY_MS
      );
      expect(fold.testWindow.startMs).toBe(
        BASE_START_MS + expected.testStart * ONE_DAY_MS
      );
      expect(fold.testWindow.endMs).toBe(
        BASE_START_MS + expected.testEnd * ONE_DAY_MS
      );

      // Train and test segments never overlap: train ends where test begins.
      expect(fold.trainWindow.endMs).toBe(fold.testWindow.startMs);
      expect(fold.trainWindow.startMs).toBeLessThan(fold.trainWindow.endMs);
      expect(fold.testWindow.startMs).toBeLessThan(fold.testWindow.endMs);

      // Selector saw only the in-sample window.
      expect(seenInSampleWindows[i]).toEqual({
        start: fold.trainWindow.start,
        end: fold.trainWindow.end,
      });

      // Separate in-sample and out-of-sample results.
      expect(fold.inSample.snapshots[0]!.timestamp).toBe(
        fold.trainWindow.startMs
      );
      expect(
        fold.inSample.snapshots[fold.inSample.snapshots.length - 1]!.timestamp
      ).toBe(fold.trainWindow.endMs);
      expect(fold.outOfSample.snapshots[0]!.timestamp).toBe(
        fold.testWindow.startMs
      );
      expect(
        fold.outOfSample.snapshots[fold.outOfSample.snapshots.length - 1]!
          .timestamp
      ).toBe(fold.testWindow.endMs);
    }

    expect(result.folds[0]!.selectedParams).toEqual({
      asset: USDC,
      allocation: "1",
    });
    expect(result.folds[1]!.selectedParams).toEqual({
      asset: USDC,
      allocation: "0.5",
    });
    expect(result.folds[2]!.selectedParams).toEqual({
      asset: USDC,
      allocation: "1",
    });
  });

  it("drops a trailing segment shorter than testDuration when the window does not divide evenly", () => {
    // 9-day window, train = 4 days, test = 2 days:
    // Fold 0: [0..4] / [4..6]
    // Fold 1: [2..6] / [6..8]
    // Trailing 1 day [8..9] is shorter than 2 days and must be dropped.
    const scenario = makeScenario(9);
    const prices = makeDailyFeed([
      "100",
      "100",
      "100",
      "100",
      "100",
      "100",
      "100",
      "100",
      "100",
      "100",
    ]);

    const result = runWalkForward({
      scenario,
      trainDuration: "P4D",
      testDuration: "P2D",
      prices,
      strategy: () => new FixedAllocationStrategy(),
      mapParams: mapAllocator,
      selectParams: () => ({ asset: USDC, allocation: "1" }),
    });

    expect(result.folds).toHaveLength(2);
    expect(result.folds[0]!.testWindow.endMs).toBe(
      BASE_START_MS + 6 * ONE_DAY_MS
    );
    expect(result.folds[1]!.testWindow.endMs).toBe(
      BASE_START_MS + 8 * ONE_DAY_MS
    );
  });

  it("computes mean and worst out-of-sample equity change and worst maximum drawdown", () => {
    // 6-day window, train = 2 days, test = 2 days -> 2 folds:
    // Fold 0: train [0..2], test [2..4]
    //   prices at days 2, 3, 4: 100 -> 120 -> 120 => +200 equity change, 0 drawdown
    // Fold 1: train [2..4], test [4..6]
    //   prices at days 4, 5, 6: 120 -> 90 -> 96 =>
    //     initialCash = 1000, buy at 120 (8.3333333 units)
    //     day 5 at 90: value = 750 => 25% drawdown (0.25)
    //     day 6 at 96: value = 800 => -200 equity change
    const scenario = makeScenario(6);
    const prices = makeDailyFeed([
      "100", // day 0
      "100", // day 1
      "100", // day 2
      "120", // day 3
      "120", // day 4
      "90", // day 5
      "96", // day 6
    ]);

    const result = runWalkForward({
      scenario,
      trainDuration: 2 * ONE_DAY_MS,
      testDuration: 2 * ONE_DAY_MS,
      prices,
      strategy: () => new FixedAllocationStrategy(),
      mapParams: mapAllocator,
      selectParams: () => ({ asset: USDC, allocation: "1" }),
    });

    expect(result.folds).toHaveLength(2);

    const fold0Change = result.folds[0]!.outOfSampleEquityChange;
    const fold1Change = result.folds[1]!.outOfSampleEquityChange;

    expect(fold0Change.toString()).toBe("200");
    // 1000 / 120 = 8.3333333 stroops-rounded -> 8.3333333 * 96 = 799.9999968, change = -200.0000032
    expect(fold1Change.toStroops()).toBeLessThan(0n);

    // Worst final equity change is fold 1.
    expect(result.aggregate.worstFinalEquityChange.toStroops()).toBe(
      fold1Change.toStroops()
    );

    // Mean final equity change is (fold0 + fold1) / 2.
    const expectedMeanStroops =
      (fold0Change.toStroops() + fold1Change.toStroops()) / 2n;
    expect(result.aggregate.meanFinalEquityChange.toStroops()).toBe(
      expectedMeanStroops
    );

    // Fold 0 had 0 drawdown; Fold 1 had ~25% drawdown.
    expect(result.folds[0]!.outOfSampleMaxDrawdown.isZero()).toBe(true);
    expect(
      result.folds[1]!.outOfSampleMaxDrawdown.gt(Decimal.fromString("0.24"))
    ).toBe(true);
    expect(
      result.folds[1]!.outOfSampleMaxDrawdown.lte(Decimal.fromString("0.25"))
    ).toBe(true);
    expect(
      result.aggregate.worstMaxDrawdown.eq(
        result.folds[1]!.outOfSampleMaxDrawdown
      )
    ).toBe(true);
  });

  it("rejects invalid fold settings with a typed WalkForwardConfigError", () => {
    const scenario = makeScenario(5);
    const prices = makeDailyFeed(["100", "100", "100", "100", "100", "100"]);
    const base = {
      scenario,
      prices,
      strategy: () => new FixedAllocationStrategy(),
      mapParams: mapAllocator,
      selectParams: () => ({ asset: USDC, allocation: "1" }),
    };

    const expectConfigError = (
      fn: () => unknown,
      code: WalkForwardConfigError["code"]
    ) => {
      try {
        fn();
        expect.unreachable(`Expected WalkForwardConfigError(${code})`);
      } catch (error) {
        expect(error).toBeInstanceOf(WalkForwardConfigError);
        expect((error as WalkForwardConfigError).code).toBe(code);
      }
    };

    // Zero or negative durations
    expectConfigError(
      () => runWalkForward({ ...base, trainDuration: 0, testDuration: "P1D" }),
      "INVALID_DURATION"
    );
    expectConfigError(
      () =>
        runWalkForward({
          ...base,
          trainDuration: "P1D",
          testDuration: -ONE_DAY_MS,
        }),
      "INVALID_DURATION"
    );
    expectConfigError(
      () =>
        runWalkForward({
          ...base,
          trainDuration: "P0D",
          testDuration: "P1D",
        }),
      "INVALID_DURATION"
    );
    expectConfigError(
      () =>
        runWalkForward({
          ...base,
          trainDuration: "not-a-duration",
          testDuration: "P1D",
        }),
      "INVALID_DURATION"
    );

    // Unaligned with scenario step (P1D)
    expectConfigError(
      () =>
        runWalkForward({
          ...base,
          trainDuration: 12 * ONE_HOUR_MS,
          testDuration: "P1D",
        }),
      "UNALIGNED_DURATION"
    );
    expectConfigError(
      () =>
        runWalkForward({
          ...base,
          trainDuration: "P1D",
          testDuration: "PT12H",
        }),
      "UNALIGNED_DURATION"
    );

    // Window too short to fit even one fold (5 days < 4 + 2 days)
    expectConfigError(
      () =>
        runWalkForward({
          ...base,
          trainDuration: "P4D",
          testDuration: "P2D",
        }),
      "WINDOW_TOO_SHORT"
    );

    // Scenario window that ends before it starts
    expectConfigError(
      () =>
        runWalkForward({
          ...base,
          scenario: {
            ...scenario,
            window: { ...scenario.window, end: scenario.window.start },
          },
          trainDuration: "P1D",
          testDuration: "P1D",
        }),
      "INVALID_SCENARIO"
    );

    // Scenario step that is not a parseable duration
    expectConfigError(
      () =>
        runWalkForward({
          ...base,
          scenario: {
            ...scenario,
            window: { ...scenario.window, step: "bogus" },
          },
          trainDuration: "P1D",
          testDuration: "P1D",
        }),
      "INVALID_SCENARIO"
    );

    // Non-integer milliseconds, empty string, and non-string input
    expectConfigError(
      () =>
        runWalkForward({ ...base, trainDuration: 1.5, testDuration: "P1D" }),
      "INVALID_DURATION"
    );
    expectConfigError(
      () => runWalkForward({ ...base, trainDuration: "", testDuration: "P1D" }),
      "INVALID_DURATION"
    );
    expectConfigError(
      () =>
        runWalkForward({
          ...base,
          trainDuration: "P1D",
          testDuration: null as unknown as string,
        }),
      "INVALID_DURATION"
    );
  });

  it("accepts a strategy instance with explicit execution and accrual and without mapParams", () => {
    const scenario = makeScenario(4);
    const prices = makeDailyFeed(["100", "100", "100", "100"]);

    const result = runWalkForward({
      scenario,
      trainDuration: "P2D",
      testDuration: "P2D",
      prices,
      strategy: new FixedAllocationStrategy(),
      selectParams: () => ({
        asset: USDC,
        allocation: FixedPointDecimal.fromString("1"),
      }),
      execution: { costSchedule: scenarioCostSchedule(scenario) },
      accrual: { cashRateAnnual: FixedPointDecimal.fromString("0.0525") },
    });

    expect(result.folds).toHaveLength(1);
    expect(result.folds[0]!.selectedParams.allocation.toString()).toBe("1");
    expect(result.folds[0]!.outOfSample.snapshots.length).toBeGreaterThan(0);
  });
});
