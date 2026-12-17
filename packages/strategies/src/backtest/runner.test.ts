import { describe, expect, it } from "vitest";

import { ONE_DAY_MS, ONE_HOUR_MS, SimulationClock } from "../clock";
import { BacktestPriceFeed } from "../feeds";
import { FixedBpsSlippageModel } from "../slippage-model";
import { BuyAndHoldStrategy } from "../strategy";
import type {
  Order,
  Strategy,
  StrategyContext,
  VenueStrategy,
} from "../strategy";
import { FixedPointDecimal } from "../types";
import type { AssetSymbol } from "../types";
import { runBacktest, serializeSnapshots } from "./runner";
import type { BacktestResult, LiquidationConfig } from "./runner";
import { LiquidationParameterModel } from "../models/liquidation-parameter";
import type { LeveragedPosition } from "../liquidation";
import { Decimal } from "../decimal";

const USDC: AssetSymbol = "USDC";
const EURC: AssetSymbol = "EURC";
const START = 1_700_000_000_000;

const amount = (value: string) => FixedPointDecimal.fromString(value);

/** A run of `steps` hourly ticks beginning at START. */
const hourly = (steps: number) =>
  new SimulationClock({
    start: START,
    end: START + steps * ONE_HOUR_MS,
    stepMs: ONE_HOUR_MS,
  });

/**
 * One USDC price per tick, taken from `prices` in tick order, so a test states
 * the path it is testing rather than interpolating between endpoints. EURC is
 * carried at a flat price of 1 in these cases, though feeds may contain any
 * subset of the engine's supported assets.
 */
const feed = (...prices: string[]) =>
  BacktestPriceFeed.create({
    USDC: prices.map((price, index) => ({
      timestamp: START + index * ONE_HOUR_MS,
      price,
    })),
    EURC: prices.map((_, index) => ({
      timestamp: START + index * ONE_HOUR_MS,
      price: "1",
    })),
  });

/** A flat USDC price across a span of `milliseconds`, for window tests. */
const flat = (milliseconds: number) =>
  BacktestPriceFeed.create({
    USDC: [
      { timestamp: START, price: "100" },
      { timestamp: START + milliseconds, price: "100" },
    ],
    EURC: [{ timestamp: START, price: "1" }],
  });

/**
 * Records the cash the strategy was handed at each `step`, and optionally buys
 * once on the first `rebalance`, so a test can tell what the runner applied
 * before the strategy ran from what it applied after.
 */
function observer(entry?: Order): { strategy: Strategy<null>; seen: string[] } {
  const seen: string[] = [];
  let entered = false;
  return {
    seen,
    strategy: {
      name: "observer",
      init: () => undefined,
      step: (context: StrategyContext) => {
        seen.push(context.portfolio.cash.toString());
      },
      rebalance: () => {
        if (entry === undefined || entered) return [];
        entered = true;
        return [entry];
      },
      close: () => [],
    },
  };
}

const hold = () => ({
  strategy: new BuyAndHoldStrategy(),
  strategyConfig: { asset: USDC },
});

describe("runBacktest", () => {
  it("runs a strategy with a volatile asset in its portfolio", () => {
    const xlmFeed = BacktestPriceFeed.create({
      XLM: [
        { timestamp: START, price: "0.10" },
        { timestamp: START + ONE_HOUR_MS, price: "0.12" },
      ],
    });
    const result = runBacktest({
      clock: hourly(1),
      assets: ["XLM"],
      prices: xlmFeed,
      strategy: new BuyAndHoldStrategy(),
      strategyConfig: { asset: "XLM" },
      initialCash: amount("1000"),
    });

    expect(result.snapshots[1]?.positions[0]?.asset).toBe("XLM");
  });

  it("observes member-tagged fills after they are applied", () => {
    const fills: Array<{
      asset: AssetSymbol;
      memberId?: string;
      size: FixedPointDecimal;
      price: FixedPointDecimal;
      fee: FixedPointDecimal;
    }> = [];
    const strategy: Strategy<null> = {
      name: "member-fill",
      init: () => undefined,
      step: () => undefined,
      rebalance: () => [{ asset: USDC, memberId: "alpha", size: amount("1") }],
      close: () => [],
    };

    runBacktest({
      clock: hourly(1),
      assets: [USDC],
      prices: feed("100", "100"),
      strategy,
      strategyConfig: null,
      initialCash: amount("1000"),
      observer: { onFill: (fill) => fills.push(fill) },
    });

    expect(fills).toEqual([
      {
        asset: USDC,
        memberId: "alpha",
        size: amount("1"),
        price: amount("100"),
        fee: amount("0"),
      },
      {
        asset: USDC,
        memberId: "alpha",
        size: amount("1"),
        price: amount("100"),
        fee: amount("0"),
      },
    ]);
  });

  it("reproduces a hand-worked buy-and-hold run", () => {
    // The reference strategy leaves 50 bps unspent so its entry fill can
    // absorb costs, so 1000 cash buys 995 / 100 = 9.95 units at tick 0.
    const result = runBacktest({
      clock: hourly(2),
      assets: [USDC],
      prices: feed("100", "110", "121"),
      ...hold(),
      initialCash: amount("1000"),
    });

    expect(result.snapshots).toHaveLength(3);
    expect(result.snapshots.map((s) => s.timestamp)).toEqual([
      START,
      START + ONE_HOUR_MS,
      START + 2 * ONE_HOUR_MS,
    ]);
    expect(result.snapshots.map((s) => s.cash.toString())).toEqual([
      "5",
      "5",
      "5",
    ]);
    expect(result.snapshots.map((s) => s.value.toString())).toEqual([
      "1000",
      "1099.5",
      "1208.95",
    ]);
    expect(result.snapshots[0]?.positions).toEqual([
      {
        asset: USDC,
        size: amount("9.95"),
        basis: amount("995"),
      },
    ]);

    // Close sells the position at the last mark, so the result ends in cash.
    expect(result.finalValue.toString()).toBe("1208.95");
    expect(result.initialCash.toString()).toBe("1000");
    expect(result.totalFees.toString()).toBe("0");
  });

  it("accrues and fills before the strategy sees the portfolio, then snapshots", () => {
    const { strategy, seen } = observer({ asset: USDC, size: amount("9.95") });
    const result = runBacktest({
      clock: hourly(2),
      assets: [USDC],
      prices: feed("100", "100", "100"),
      strategy,
      strategyConfig: null,
      initialCash: amount("1000"),
      accrual: {
        cashRatePerSecond: amount("0.0001"),
        fundingRate: { ratePerSecond: amount("0.0001") },
      },
    });

    // The entry fill lands at tick 0, so 1000 becomes 5 and stays there until
    // the first interval closes. Tick 1 then charges the long funding of
    // 995 * 0.0001 * 3600 = 358.2 on the position marked at 100 and credits
    // interest of 5 * 0.0001 * 3600 = 1.8 on the cash, and the strategy is
    // handed the net. Tick 2 accrues interest on that negative balance instead.
    expect(seen).toEqual(["1000", "-351.4", "-836.104"]);
    expect(result.totalFunding.toString()).toBe("-716.4");
    expect(result.totalInterest.toString()).toBe("-124.704");
    expect(result.snapshots.map((s) => s.cash.toString())).toEqual([
      "5",
      "-351.4",
      "-836.104",
    ]);
    expect(result.snapshots.map((s) => s.value.toString())).toEqual([
      "1000",
      "643.6",
      "158.896",
    ]);
  });

  it("prorates accrual to the clock step", () => {
    const window = ONE_DAY_MS;
    const run = (clock: SimulationClock) => {
      const { strategy } = observer({ asset: USDC, size: amount("9.95") });
      return runBacktest({
        clock,
        assets: [USDC],
        prices: flat(window),
        strategy,
        strategyConfig: null,
        initialCash: amount("1000"),
        accrual: { fundingRate: { ratePerSecond: amount("0.0001") } },
      });
    };

    const hourlyTotal = run(
      new SimulationClock({
        start: START,
        end: START + window,
        stepMs: ONE_HOUR_MS,
      })
    ).totalFunding;
    const dailyTotal = run(
      new SimulationClock({ start: START, end: START + window, stepMs: window })
    ).totalFunding;

    // Funding is charged on the marked notional, which does not grow, so 24
    // hourly intervals and one daily interval accrue the identical total,
    // which the long pays: 995 * 0.0001 * 86400 = 8596.8.
    expect(dailyTotal.toString()).toBe("-8596.8");
    expect(hourlyTotal.toString()).toBe("-8596.8");
  });

  it("makes longs pay a positive rate and shorts a negative one, netting an equal book", () => {
    const funding = (ratePerSecond: string, ...orders: Order[]) =>
      runBacktest({
        clock: hourly(1),
        assets: [USDC, EURC],
        prices: feed("100", "100"),
        strategy: {
          name: "book",
          init: () => undefined,
          step: () => undefined,
          rebalance: (context) =>
            context.market.timestamp === START ? orders : [],
          close: () => [],
        },
        strategyConfig: null,
        initialCash: amount("1000"),
        accrual: { fundingRate: { ratePerSecond: amount(ratePerSecond) } },
      }).totalFunding.toString();
    const long: Order = { asset: USDC, size: amount("2") };
    const short: Order = { asset: EURC, size: amount("-200") };

    // 2 USDC at 100 and 200 EURC at 1 both mark at 200 of notional, so one
    // hour at a positive rate moves 200 * 0.0001 * 3600 = 72 from the long to
    // the short. A negative rate moves the same amount the other way.
    expect(funding("0.0001", long)).toBe("-72");
    expect(funding("0.0001", short)).toBe("72");
    expect(funding("0.0001", long, short)).toBe("0");
    expect(funding("-0.0001", long)).toBe("72");
    expect(funding("-0.0001", short)).toBe("-72");
    expect(funding("-0.0001", long, short)).toBe("0");
  });

  it("makes cash interest step-invariant by carrying the sub-stroop remainder", () => {
    // #1045: 5 units of cash idle for 3 s at 0.0000001 per second earn 15
    // stroops in one tick. Two 1.5 s ticks truncate to 7 each unless the
    // half-stroop remainder is carried, which used to lose a stroop.
    const window = 3_000;
    const run = (stepMs: number) => {
      const { strategy } = observer();
      return runBacktest({
        clock: new SimulationClock({
          start: START,
          end: START + window,
          stepMs,
        }),
        assets: [USDC],
        prices: flat(window),
        strategy,
        strategyConfig: null,
        initialCash: amount("5"),
        accrual: { cashRatePerSecond: amount("0.0000001") },
      });
    };

    const split = run(1_500);
    const single = run(3_000);

    expect(single.totalInterest.toString()).toBe("0.0000015");
    expect(split.totalInterest.toString()).toBe("0.0000015");
    expect(split.totalInterest.toStroops()).toBe(
      single.totalInterest.toStroops()
    );
    const last = (result: BacktestResult) =>
      result.snapshots[result.snapshots.length - 1]?.cash.toString();
    expect(last(split)).toBe("5.0000015");
    expect(last(split)).toBe(last(single));
  });

  it("reports fractional venue yield as total interest and an accrual event", () => {
    const window = 1_000;
    const observedVenueYield: string[] = [];
    const strategy: VenueStrategy<null> = {
      name: "fractional-venue-yield",
      init: () => undefined,
      step: () => undefined,
      rebalance: (context) =>
        context.market.timestamp === START
          ? [
              {
                kind: "deploy",
                venueId: "fractional",
                asset: USDC,
                amount: amount("1"),
              },
            ]
          : [],
      close: () => [],
    };

    const result = runBacktest({
      clock: new SimulationClock({
        start: START,
        end: START + window,
        stepMs: 1,
      }),
      assets: [USDC],
      prices: BacktestPriceFeed.create({
        USDC: [
          { timestamp: START, price: "1" },
          { timestamp: START + window, price: "1" },
        ],
      }),
      strategy,
      strategyConfig: null,
      initialCash: amount("1"),
      accrual: {
        venueRates: {
          fractional: { ratePerSecond: amount("0.0000001") },
        },
      },
      observer: {
        onAccrual: ({ transactions }) => {
          for (const transaction of transactions) {
            if (transaction.type === "venue-yield") {
              observedVenueYield.push(transaction.amount.toString());
            }
          }
        },
      },
    });

    expect(result.totalInterest.toString()).toBe("0.0000001");
    expect(result.finalValue.toString()).toBe("1.0000001");
    expect(observedVenueYield).toEqual(["0.0000001"]);
  });

  it("fills orders through the cost model after slippage", () => {
    const result = runBacktest({
      clock: hourly(1),
      assets: [USDC],
      prices: feed("100", "100"),
      ...hold(),
      initialCash: amount("1000"),
      execution: {
        slippageModel: new FixedBpsSlippageModel(100n),
        costSchedule: {
          swapFeeRate: amount("0.001"),
          networkFee: amount("0.1"),
        },
      },
    });

    // The entry buys 9.95 units at a 1% worse price, so 1004.95 of notional
    // and 1004.95 * 0.001 + 0.1 = 1.10495 of cost, which the 50 bps the
    // strategy withheld does not cover. Closing sells at 1% worse than the
    // mark instead, so the second fill costs 985.05 * 0.001 + 0.1 and leaves
    // 977.91. The closing leg is why the total is not simply the entry cost.
    expect(result.snapshots[0]?.cash.toString()).toBe("-6.05495");
    expect(result.totalFees.toString()).toBe("2.19");
    expect(result.finalValue.toString()).toBe("977.91");
  });

  it("reduces a position on a sell and settles the cash", () => {
    const scale: Strategy<null> = {
      name: "scale-out",
      init: () => undefined,
      step: () => undefined,
      rebalance: (context) => {
        const held = context.portfolio.getPosition(USDC);
        if (held === undefined) return [{ asset: USDC, size: amount("10") }];
        if (held.size.equals(amount("10"))) {
          return [{ asset: USDC, size: amount("-4") }];
        }
        return [];
      },
      close: () => [],
    };

    const result = runBacktest({
      clock: hourly(2),
      assets: [USDC],
      prices: feed("100", "100", "100"),
      strategy: scale,
      strategyConfig: null,
      initialCash: amount("1000"),
    });

    // Buying 10 at 100 spends the lot. Selling 4 of those at the same price
    // releases four tenths of the basis, so cash recovers 400 and the position
    // keeps 600 of basis against 6 units.
    expect(result.snapshots[0]?.cash.toString()).toBe("0");
    expect(result.snapshots[0]?.positions).toEqual([
      { asset: USDC, size: amount("10"), basis: amount("1000") },
    ]);
    expect(result.snapshots[1]?.cash.toString()).toBe("400");
    expect(result.snapshots[1]?.positions).toEqual([
      { asset: USDC, size: amount("6"), basis: amount("600") },
    ]);
    expect(result.snapshots[1]?.value.toString()).toBe("1000");
  });

  it("records every held position, sorted, on every snapshot", () => {
    const both: Strategy<null> = {
      name: "both-assets",
      init: () => undefined,
      step: () => undefined,
      rebalance: (): Order[] => [
        { asset: USDC, size: amount("2") },
        { asset: EURC, size: amount("300") },
      ],
      close: () => [],
    };

    const result = runBacktest({
      clock: hourly(1),
      assets: [USDC, EURC],
      prices: feed("100", "100"),
      strategy: both,
      strategyConfig: null,
      initialCash: amount("1000"),
    });

    // Positions come out in asset order rather than fill order, and both are
    // marked: 2 * 100 + 300 * 1 back alongside the 500 of cash left over.
    expect(result.snapshots[0]?.positions).toEqual([
      { asset: EURC, size: amount("300"), basis: amount("300") },
      { asset: USDC, size: amount("2"), basis: amount("200") },
    ]);
    expect(result.snapshots[0]?.cash.toString()).toBe("500");
    expect(result.snapshots[0]?.value.toString()).toBe("1000");
  });

  it("produces byte-identical snapshots for identical inputs", () => {
    const build = (): BacktestResult =>
      runBacktest({
        clock: hourly(3),
        assets: [USDC],
        prices: feed("100", "108", "99", "121"),
        ...hold(),
        initialCash: amount("1000"),
        execution: {
          slippageModel: new FixedBpsSlippageModel(25n),
          costSchedule: {
            swapFeeRate: amount("0.0005"),
            networkFee: amount("0.01"),
          },
        },
        accrual: {
          cashRatePerSecond: amount("0.00001"),
          fundingRate: { ratePerSecond: amount("0.00002") },
        },
      });

    expect(serializeSnapshots(build().snapshots)).toBe(
      serializeSnapshots(build().snapshots)
    );
    expect(() =>
      JSON.parse(serializeSnapshots(build().snapshots))
    ).not.toThrow();
  });

  it("serializes snapshots to a canonical string", () => {
    const result = runBacktest({
      clock: hourly(1),
      assets: [USDC],
      prices: feed("100", "110"),
      ...hold(),
      initialCash: amount("1000"),
    });

    expect(serializeSnapshots(result.snapshots)).toBe(
      `[{"index":0,"timestamp":${START},"cash":"5",` +
        `"positions":[{"asset":"USDC","size":"9.95","basis":"995"}],` +
        `"value":"1000"},` +
        `{"index":1,"timestamp":${START + ONE_HOUR_MS},"cash":"5",` +
        `"positions":[{"asset":"USDC","size":"9.95","basis":"995"}],` +
        `"value":"1099.5"}]`
    );
  });

  it("drives the lifecycle once per tick in order, then closes once", () => {
    const calls: string[] = [];
    const strategy: Strategy<null> = {
      name: "recorder",
      init: ({ startingCapital }) => {
        calls.push(`init:${startingCapital.toString()}`);
      },
      step: (context) => {
        calls.push(`step:${context.market.timestamp - START}`);
      },
      rebalance: (context) => {
        calls.push(`rebalance:${context.market.timestamp - START}`);
        return [];
      },
      close: () => {
        calls.push("close");
        return [];
      },
    };

    runBacktest({
      clock: hourly(2),
      assets: [USDC],
      prices: feed("100", "100", "100"),
      strategy,
      strategyConfig: null,
      initialCash: amount("1000"),
    });

    expect(calls).toEqual([
      "init:1000",
      "step:0",
      "rebalance:0",
      `step:${ONE_HOUR_MS}`,
      `rebalance:${ONE_HOUR_MS}`,
      `step:${2 * ONE_HOUR_MS}`,
      `rebalance:${2 * ONE_HOUR_MS}`,
      "close",
    ]);
  });

  it("rejects an order for an asset the run does not price", () => {
    const stray: Strategy<null> = {
      name: "stray",
      init: () => undefined,
      step: () => undefined,
      rebalance: (): Order[] => [{ asset: EURC, size: amount("1") }],
      close: () => [],
    };

    expect(() =>
      runBacktest({
        clock: hourly(1),
        assets: [USDC],
        prices: feed("100", "100"),
        strategy: stray,
        strategyConfig: null,
        initialCash: amount("1000"),
      })
    ).toThrow(/no price for "EURC"/);
  });

  it("rejects an order with no size", () => {
    const empty: Strategy<null> = {
      name: "empty",
      init: () => undefined,
      step: () => undefined,
      rebalance: (): Order[] => [{ asset: USDC, size: amount("0") }],
      close: () => [],
    };

    expect(() =>
      runBacktest({
        clock: hourly(1),
        assets: [USDC],
        prices: feed("100", "100"),
        strategy: empty,
        strategyConfig: null,
        initialCash: amount("1000"),
      })
    ).toThrow(/quantity must be positive/i);
  });

  it("follows the portfolio's cash rule rather than refusing an over-buy", () => {
    // `Portfolio` documents that cash may go negative, so the runner does not
    // add a second, stricter rule on top of it.
    const overBuy: Strategy<null> = {
      name: "over-buy",
      init: () => undefined,
      step: () => undefined,
      rebalance: (): Order[] => [{ asset: USDC, size: amount("20") }],
      close: () => [],
    };

    const result = runBacktest({
      clock: hourly(0),
      assets: [USDC],
      prices: feed("100"),
      strategy: overBuy,
      strategyConfig: null,
      initialCash: amount("1000"),
    });

    expect(result.snapshots[0]?.cash.toString()).toBe("-1000");
    expect(result.snapshots[0]?.value.toString()).toBe("1000");
  });

  it("leaves an open position open when the strategy will not unwind it", () => {
    const buyAndNeverSell: Strategy<null> = {
      name: "no-unwind",
      init: () => undefined,
      step: () => undefined,
      rebalance: (): Order[] => [{ asset: USDC, size: amount("10") }],
      close: () => [],
    };

    const result = runBacktest({
      clock: hourly(1),
      assets: [USDC],
      prices: feed("100", "110"),
      strategy: buyAndNeverSell,
      strategyConfig: null,
      initialCash: amount("1000"),
    });

    expect(result.finalValue.toString()).toBe("1100");
  });
});

describe("runBacktest with liquidation", () => {
  const USDC: AssetSymbol = "USDC";
  const ETH: AssetSymbol = "ETH";
  const START = 1_700_000_000_000;

  const amount = (value: string) => FixedPointDecimal.fromString(value);

  const hourly = (steps: number) =>
    new SimulationClock({
      start: START,
      end: START + steps * ONE_HOUR_MS,
      stepMs: ONE_HOUR_MS,
    });

  // Liquidation model: 80% threshold, 5% penalty
  const liquidationModel = new LiquidationParameterModel(
    Decimal.fromString("0.5"), // max LTV
    Decimal.fromString("0.8"), // liquidation threshold
    Decimal.fromString("0.05") // penalty
  );

  /**
   * Strategy that opens a leveraged position: long ETH collateral, short USDC debt.
   * The adapter extracts this as a LeveragedPosition for the liquidation engine.
   */
  function leveragedStrategy(
    getPositions: (portfolio: any, _prices: any) => readonly LeveragedPosition[]
  ): { strategy: Strategy<null>; liquidationConfig: LiquidationConfig } {
    const strategy: Strategy<null> = {
      name: "leveraged",
      init: () => undefined,
      step: () => undefined,
      rebalance: (context) => {
        if (context.market.timestamp === START) {
          // Buy 10 ETH at 2000 (collateral)
          // Borrow 10000 USDC (debt) - represented as short USDC position
          return [
            { asset: ETH, size: amount("10"), reason: "buy collateral" },
            { asset: USDC, size: amount("-10000"), reason: "borrow debt" },
          ];
        }
        return [];
      },
      close: () => [],
    };

    const liquidationConfig: LiquidationConfig = {
      model: liquidationModel,
      getPositions,
    };

    return { strategy, liquidationConfig };
  }

  /** Negate a FixedPointDecimal (since there's no .negate() method). */
  const neg = (value: FixedPointDecimal): FixedPointDecimal =>
    FixedPointDecimal.fromStroops(-value.toStroops());

  it("liquidates an underwater position and records the event", () => {
    // ETH price drops from 2000 to 1500, making the position underwater
    // Collateral: 10 ETH * 1500 = 15000
    // Debt: 10000 USDC
    // Health factor: 15000 * 0.8 / 10000 = 1.2 (still safe)
    // Need price to drop further: at 1250, HF = 10000 * 0.8 / 10000 = 1.0 (boundary)
    // At 1200, HF = 9600 / 10000 = 0.96 (liquidatable)
    const ethFeed = BacktestPriceFeed.create({
      USDC: [
        { timestamp: START, price: "1" },
        { timestamp: START + ONE_HOUR_MS, price: "1" },
        { timestamp: START + 2 * ONE_HOUR_MS, price: "1" },
      ],
      ETH: [
        { timestamp: START, price: "2000" },
        { timestamp: START + ONE_HOUR_MS, price: "1200" }, // Price crash triggers liquidation
        { timestamp: START + 2 * ONE_HOUR_MS, price: "1200" },
      ],
    });

    const getPositions = (portfolio: any, _prices: any): readonly LeveragedPosition[] => {
      const ethPos = portfolio.getPosition(ETH);
      const usdcPos = portfolio.getPosition(USDC);
      if (!ethPos || !usdcPos) return [];
      // Long ETH is collateral, short USDC is debt
      return [
        {
          id: "pos-1",
          collateralAsset: ETH,
          collateralAmount: ethPos.size, // positive = long
          debtAsset: USDC,
          debtAmount: neg(usdcPos.size), // negative = short, so negate to get positive debt
        },
      ];
    };

    const { strategy, liquidationConfig } = leveragedStrategy(getPositions);

    const result = runBacktest({
      clock: hourly(2),
      assets: [USDC, ETH],
      prices: ethFeed,
      strategy,
      strategyConfig: null,
      initialCash: amount("10000"),
      liquidation: liquidationConfig,
    });

    // Should have one liquidation event
    expect(result.liquidations).toHaveLength(1);
    const event = result.liquidations[0]!;
    expect(event.positionId).toBe("pos-1");
    expect(event.timestamp).toBe(START + ONE_HOUR_MS);
    expect(event.debtCleared.toString()).toBe("10000");
    // Collateral seized should cover debt + 5% penalty = 10500 USDC worth
    // At ETH price 1200, that's 10500 / 1200 = 8.75 ETH
    expect(event.collateralSeized.toString()).toBe("8.75");
    // Realized loss should be 0 since collateral covers debt + penalty
    expect(event.realizedLoss.toString()).toBe("0");
    expect(event.healthFactor.toString()).toBe("0.96");

    // Portfolio should have reduced ETH position (10 - 8.75 = 1.25 ETH remaining)
    // and no USDC debt (short position closed)
    const finalEthPos = result.snapshots[2]?.positions.find((p) => p.asset === ETH);
    const finalUsdcPos = result.snapshots[2]?.positions.find((p) => p.asset === USDC);
    expect(finalEthPos?.size.toString()).toBe("1.25");
    expect(finalUsdcPos).toBeUndefined(); // Debt fully cleared
  });

  it("does not liquidate a healthy position", () => {
    // ETH price drops but stays above liquidation threshold
    const ethFeed = BacktestPriceFeed.create({
      USDC: [
        { timestamp: START, price: "1" },
        { timestamp: START + ONE_HOUR_MS, price: "1" },
        { timestamp: START + 2 * ONE_HOUR_MS, price: "1" },
      ],
      ETH: [
        { timestamp: START, price: "2000" },
        { timestamp: START + ONE_HOUR_MS, price: "1500" }, // HF = 1.2, safe
        { timestamp: START + 2 * ONE_HOUR_MS, price: "1500" },
      ],
    });

    const getPositions = (portfolio: any, _prices: any): readonly LeveragedPosition[] => {
      const ethPos = portfolio.getPosition(ETH);
      const usdcPos = portfolio.getPosition(USDC);
      if (!ethPos || !usdcPos) return [];
      return [
        {
          id: "pos-1",
          collateralAsset: ETH,
          collateralAmount: ethPos.size,
          debtAsset: USDC,
          debtAmount: neg(usdcPos.size),
        },
      ];
    };

    const { strategy, liquidationConfig } = leveragedStrategy(getPositions);

    const result = runBacktest({
      clock: hourly(2),
      assets: [USDC, ETH],
      prices: ethFeed,
      strategy,
      strategyConfig: null,
      initialCash: amount("10000"),
      liquidation: liquidationConfig,
    });

    // No liquidations should occur
    expect(result.liquidations).toHaveLength(0);

    // Position should remain unchanged
    const finalEthPos = result.snapshots[2]?.positions.find((p) => p.asset === ETH);
    const finalUsdcPos = result.snapshots[2]?.positions.find((p) => p.asset === USDC);
    expect(finalEthPos?.size.toString()).toBe("10");
    expect(finalUsdcPos?.size.toString()).toBe("-10000");
  });

  it("behaves identically to no-liquidation run when liquidation config is omitted", () => {
    // Same price path as the liquidating test, but no liquidation config
    const ethFeed = BacktestPriceFeed.create({
      USDC: [
        { timestamp: START, price: "1" },
        { timestamp: START + ONE_HOUR_MS, price: "1" },
        { timestamp: START + 2 * ONE_HOUR_MS, price: "1" },
      ],
      ETH: [
        { timestamp: START, price: "2000" },
        { timestamp: START + ONE_HOUR_MS, price: "1200" },
        { timestamp: START + 2 * ONE_HOUR_MS, price: "1200" },
      ],
    });

    const strategy: Strategy<null> = {
      name: "leveraged-no-liquidation",
      init: () => undefined,
      step: () => undefined,
      rebalance: (context) => {
        if (context.market.timestamp === START) {
          return [
            { asset: ETH, size: amount("10"), reason: "buy collateral" },
            { asset: USDC, size: amount("-10000"), reason: "borrow debt" },
          ];
        }
        return [];
      },
      close: () => [],
    };

    const result = runBacktest({
      clock: hourly(2),
      assets: [USDC, ETH],
      prices: ethFeed,
      strategy,
      strategyConfig: null,
      initialCash: amount("10000"),
      // No liquidation config
    });

    // No liquidations field should be empty array
    expect(result.liquidations).toHaveLength(0);

    // Position should remain unchanged (no liquidation applied)
    const finalEthPos = result.snapshots[2]?.positions.find((p) => p.asset === ETH);
    const finalUsdcPos = result.snapshots[2]?.positions.find((p) => p.asset === USDC);
    expect(finalEthPos?.size.toString()).toBe("10");
    expect(finalUsdcPos?.size.toString()).toBe("-10000");

    // Final value should reflect the underwater position
    // 10 ETH * 1200 - 10000 USDC = 12000 - 10000 = 2000 equity + 10000 cash = 12000? Wait...
    // Actually initial cash 10000, bought 10 ETH (20000), borrowed 10000 USDC
    // Net cash: 10000 - 20000 + 10000 = 0
    // At tick 1: 10 ETH * 1200 = 12000, debt 10000, equity = 2000
    expect(result.snapshots[1]?.value.toString()).toBe("2000");
  });

  it("accumulates liquidation events across multiple ticks", () => {
    // Two positions, one liquidates at tick 1, another at tick 2
    const ethFeed = BacktestPriceFeed.create({
      USDC: [
        { timestamp: START, price: "1" },
        { timestamp: START + ONE_HOUR_MS, price: "1" },
        { timestamp: START + 2 * ONE_HOUR_MS, price: "1" },
        { timestamp: START + 3 * ONE_HOUR_MS, price: "1" },
      ],
      ETH: [
        { timestamp: START, price: "2000" },
        { timestamp: START + ONE_HOUR_MS, price: "1200" }, // Position 1 liquidates
        { timestamp: START + 2 * ONE_HOUR_MS, price: "1000" }, // Position 2 liquidates
        { timestamp: START + 3 * ONE_HOUR_MS, price: "1000" },
      ],
    });

    const strategy: Strategy<null> = {
      name: "multi-liquidation",
      init: () => undefined,
      step: () => undefined,
      rebalance: (context) => {
        if (context.market.timestamp === START) {
          return [
            { asset: ETH, size: amount("10"), reason: "pos1 collateral" },
            { asset: USDC, size: amount("-10000"), reason: "pos1 debt" },
            // Position 2: 7 ETH collateral, 6000 USDC debt
            // At ETH=1200: HF = 7*1200*0.8/6000 = 1.12 (safe)
            // At ETH=1000: HF = 7*1000*0.8/6000 = 0.933 (liquidatable)
            { asset: ETH, size: amount("7"), reason: "pos2 collateral", memberId: "pos2" },
            { asset: USDC, size: amount("-6000"), reason: "pos2 debt", memberId: "pos2" },
          ];
        }
        return [];
      },
      close: () => [],
    };

    const getPositions = (portfolio: any, _prices: any): readonly LeveragedPosition[] => {
      const positions: LeveragedPosition[] = [];
      // Position 1 (no memberId)
      const ethPos1 = portfolio.getPosition(ETH);
      const usdcPos1 = portfolio.getPosition(USDC);
      if (ethPos1 && usdcPos1) {
        positions.push({
          id: "pos-1",
          collateralAsset: ETH,
          collateralAmount: ethPos1.size,
          debtAsset: USDC,
          debtAmount: neg(usdcPos1.size),
        });
      }
      // Position 2 (memberId: "pos2")
      const ethPos2 = portfolio.getPosition(ETH, "pos2");
      const usdcPos2 = portfolio.getPosition(USDC, "pos2");
      if (ethPos2 && usdcPos2) {
        positions.push({
          id: "pos-2",
          collateralAsset: ETH,
          collateralAmount: ethPos2.size,
          debtAsset: USDC,
          debtAmount: neg(usdcPos2.size),
          memberId: "pos2",
        });
      }
      return positions;
    };

    const liquidationConfig: LiquidationConfig = {
      model: liquidationModel,
      getPositions,
    };

    const result = runBacktest({
      clock: hourly(3),
      assets: [USDC, ETH],
      prices: ethFeed,
      strategy,
      strategyConfig: null,
      initialCash: amount("20000"),
      liquidation: liquidationConfig,
    });

    // Should have two liquidation events at different timestamps
    expect(result.liquidations).toHaveLength(2);
    expect(result.liquidations[0]!.positionId).toBe("pos-1");
    expect(result.liquidations[0]!.timestamp).toBe(START + ONE_HOUR_MS);
    expect(result.liquidations[1]!.positionId).toBe("pos-2");
    expect(result.liquidations[1]!.timestamp).toBe(START + 2 * ONE_HOUR_MS);
  });

  it("records realized loss when collateral cannot cover debt and penalty", () => {
    // Severe crash: ETH drops to 500
    // Collateral: 10 ETH * 500 = 5000
    // Debt: 10000 USDC
    // Required: 10000 * 1.05 = 10500
    // Shortfall: 10500 - 5000 = 5500 realized loss
    const ethFeed = BacktestPriceFeed.create({
      USDC: [
        { timestamp: START, price: "1" },
        { timestamp: START + ONE_HOUR_MS, price: "1" },
      ],
      ETH: [
        { timestamp: START, price: "2000" },
        { timestamp: START + ONE_HOUR_MS, price: "500" },
      ],
    });

    const getPositions = (portfolio: any, _prices: any): readonly LeveragedPosition[] => {
      const ethPos = portfolio.getPosition(ETH);
      const usdcPos = portfolio.getPosition(USDC);
      if (!ethPos || !usdcPos) return [];
      return [
        {
          id: "pos-1",
          collateralAsset: ETH,
          collateralAmount: ethPos.size,
          debtAsset: USDC,
          debtAmount: neg(usdcPos.size),
        },
      ];
    };

    const { strategy, liquidationConfig } = leveragedStrategy(getPositions);

    const result = runBacktest({
      clock: hourly(1),
      assets: [USDC, ETH],
      prices: ethFeed,
      strategy,
      strategyConfig: null,
      initialCash: amount("10000"),
      liquidation: liquidationConfig,
    });

    expect(result.liquidations).toHaveLength(1);
    const event = result.liquidations[0]!;
    // All 10 ETH seized (5000 value), debt 10000, penalty 500
    // Realized loss = 10000 - 5000 = 5000 (debt not covered)
    // Wait, the penalty is on top of debt: required = 10500, collateral = 5000
    // So realized loss = 10500 - 5000 = 5500? No, realized loss is debt - seized value
    // Looking at liquidation.ts: realizedLoss = capped && debtValue.gt(seizedValue) ? debtValue.sub(seizedValue) : 0
    // So realized loss = 10000 - 5000 = 5000
    expect(event.collateralSeized.toString()).toBe("10");
    expect(event.realizedLoss.toString()).toBe("5000");
    expect(event.debtCleared.toString()).toBe("10000");

    // Portfolio should have no ETH and no USDC debt
    const finalEthPos = result.snapshots[1]?.positions.find((p) => p.asset === ETH);
    const finalUsdcPos = result.snapshots[1]?.positions.find((p) => p.asset === USDC);
    expect(finalEthPos).toBeUndefined();
    expect(finalUsdcPos).toBeUndefined();
    // Cash should reflect the loss: initial 10000 - 20000 (buy ETH) + 10000 (borrow) - 5000 (realized loss) = -5000? 
    // Actually the portfolio accounting: 
    // Tick 0: cash = 10000 - 20000 + 10000 = 0
    // Tick 1 liquidation: sell 10 ETH at 500 = +5000 cash, buy 10000 USDC at 1 = -10000 cash
    // Net cash change = -5000, so cash = -5000
    expect(result.snapshots[1]?.cash.toString()).toBe("-5000");
  });
});
