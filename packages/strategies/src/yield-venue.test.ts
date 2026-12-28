import { describe, expect, it } from "vitest";
import {
  BUY_AND_HOLD_ID,
  FixedPointDecimal,
  InvalidVenueOperationError,
  MissingSourceDataError,
  ONE_DAY_MS,
  ONE_HOUR_MS,
  STRATEGY_DEFINITIONS,
  STRATEGY_VERSION_1,
  SimulationClock,
  StaticPriceFeed,
  StrategyParamsError,
  YIELD_VENUE_ID,
  YieldVenueStrategy,
  executeScenario,
  parseScenario,
  resolveScenarioSources,
  resolveStrategy,
  runBacktest,
  scenarioClock,
  serializeSnapshots,
} from "./index";
import type {
  HistoricalRow,
  Scenario,
  VenueId,
  VenueYieldRate,
} from "./index";

const START = 1_700_000_000_000;
const USDC_FEED = StaticPriceFeed.create({ USDC: "1.0000000" });

function buildVenueScenario(overrides?: {
  strategyId?: string;
  params?: Record<string, string>;
  rateSource?: "blend" | "defindex";
}) {
  return {
    schemaVersion: 1,
    window: {
      start: "2024-01-01T00:00:00Z",
      end: "2024-01-31T00:00:00Z",
      step: "P1D",
    },
    assets: ["USDC"],
    source: {
      price: "horizon",
      rate: overrides?.rateSource ?? "blend",
    },
    startingCapital: "10000.0000000",
    strategy: {
      id: overrides?.strategyId ?? YIELD_VENUE_ID,
      version: STRATEGY_VERSION_1,
      params: overrides?.params ?? {
        asset: "USDC",
        venues: "blend, defindex",
        rebalanceBandBps: "50",
      },
    },
    seed: "yield-venue-test-seed",
  } as const;
}

function buildHistoricalRows(
  scenario: Scenario,
  rates: Readonly<Record<string, string>>
): HistoricalRow[] {
  const clock = scenarioClock(scenario);
  const rows: HistoricalRow[] = [];
  for (const asset of scenario.assets) {
    for (let i = 0; i <= clock.stepCount; i += 1) {
      rows.push({
        asset,
        timestamp: clock.timestampAt(i),
        price: "1.0000000",
        kind: "price",
      });
    }
  }
  for (const [venue, rate] of Object.entries(rates)) {
    for (let i = 0; i <= clock.stepCount; i += 1) {
      rows.push({
        asset: venue,
        timestamp: clock.timestampAt(i),
        rate,
        kind: "rate",
      });
    }
  }
  return rows;
}

describe("YieldVenueStrategy", () => {
  it("deploys all cash to the highest-rate venue on tick 0 and withdraws on close", () => {
    const venueRates: Record<VenueId, VenueYieldRate> = {
      blend: { annualRate: FixedPointDecimal.fromString("0.05") },
      defindex: { annualRate: FixedPointDecimal.fromString("0.08") },
    };

    const result = runBacktest({
      clock: new SimulationClock({
        start: START,
        end: START + 10 * ONE_DAY_MS,
        stepMs: ONE_DAY_MS,
      }),
      assets: ["USDC"],
      prices: USDC_FEED,
      strategy: new YieldVenueStrategy(),
      strategyConfig: {
        asset: "USDC",
        venues: ["blend", "defindex"],
        rebalanceBandBps: 50,
        venueRates,
      },
      initialCash: FixedPointDecimal.fromString("10000"),
      accrual: { venueRates },
    });

    expect(result.strategyName).toBe("yield-venue");
    expect(result.snapshots[0]?.venues).toHaveLength(1);
    expect(result.snapshots[0]?.venues?.[0]?.venueId).toBe("defindex");
    expect(result.snapshots[0]?.venues?.[0]?.deployedPrincipal.toString()).toBe(
      "10000"
    );
    expect(result.totalInterest.toStroops()).toBeGreaterThan(0n);
    expect(result.strategyEquity.toStroops()).toBe(
      result.initialCash.add(result.totalInterest).toStroops()
    );
  });

  it("suppresses rebalancing when the rate gap is below rebalanceBandBps and moves when at or above it", () => {
    // Mutable rates record to simulate a rate shift between ticks in a unit test.
    const venueRates: Record<VenueId, VenueYieldRate> = {
      blend: { annualRate: FixedPointDecimal.fromString("0.05") },
      defindex: { annualRate: FixedPointDecimal.fromString("0.06") },
    };

    const clock = new SimulationClock({
      start: START,
      end: START + 3 * ONE_DAY_MS,
      stepMs: ONE_DAY_MS,
    });

    const strategy = new YieldVenueStrategy();
    const seenVenues: string[] = [];

    runBacktest({
      clock,
      assets: ["USDC"],
      prices: USDC_FEED,
      strategy,
      strategyConfig: {
        asset: "USDC",
        venues: ["blend", "defindex"],
        rebalanceBandBps: 100, // 1.00% band
        venueRates,
      },
      initialCash: FixedPointDecimal.fromString("10000"),
      accrual: { venueRates },
      observer: {
        onSnapshot(snapshot) {
          seenVenues.push(snapshot.venues?.[0]?.venueId ?? "none");
          if (snapshot.index === 0) {
            // Tick 1: blend rises to 6.50% (gap = 50 bps < 100 bps band) -> stay in defindex
            venueRates.blend = {
              annualRate: FixedPointDecimal.fromString("0.065"),
            };
          } else if (snapshot.index === 1) {
            // Tick 2: blend rises to 7.00% (gap = 100 bps >= 100 bps band) -> move to blend
            venueRates.blend = {
              annualRate: FixedPointDecimal.fromString("0.07"),
            };
          }
        },
      },
    });

    // Tick 0: defindex (6% > 5%)
    // Tick 1: stays in defindex because 6.5% - 6.0% = 50 bps < 100 bps
    // Tick 2: moves to blend because 7.0% - 6.0% = 100 bps >= 100 bps
    // Tick 3: stays in blend
    expect(seenVenues).toEqual(["defindex", "defindex", "blend", "blend"]);
  });

  it("throws InvalidVenueOperationError when initialized with an unknown venue", () => {
    const strategy = new YieldVenueStrategy();
    expect(() =>
      strategy.init({
        startingCapital: FixedPointDecimal.fromString("1000"),
        config: {
          asset: "USDC",
          venues: ["blend", "unknown-venue"],
          rebalanceBandBps: 50,
          venueRates: {
            blend: { annualRate: FixedPointDecimal.fromString("0.05") },
          },
        },
      })
    ).toThrow(InvalidVenueOperationError);
  });
});

describe("yield-venue registry and scenario integration", () => {
  it("is registered in STRATEGY_DEFINITIONS as yield-venue@1.0.0", () => {
    const def = STRATEGY_DEFINITIONS.find(
      (d) => d.id === YIELD_VENUE_ID && d.version === STRATEGY_VERSION_1
    );
    expect(def).toBeDefined();
  });

  it("resolves via resolveStrategy and rejects unknown venue ids with StrategyParamsError", () => {
    const venueRates: Record<VenueId, VenueYieldRate> = {
      blend: { annualRate: FixedPointDecimal.fromString("0.05") },
      defindex: { annualRate: FixedPointDecimal.fromString("0.08") },
    };

    const resolved = resolveStrategy(
      YIELD_VENUE_ID,
      STRATEGY_VERSION_1,
      { asset: "USDC", venues: "blend, defindex", rebalanceBandBps: "50" },
      { venueRates }
    );
    expect(resolved.strategy).toBeInstanceOf(YieldVenueStrategy);
    expect(resolved.config.asset).toBe("USDC");
    expect(resolved.config.venues).toEqual(["blend", "defindex"]);
    expect(resolved.config.rebalanceBandBps).toBe(50);

    expect(() =>
      resolveStrategy(
        YIELD_VENUE_ID,
        STRATEGY_VERSION_1,
        { asset: "USDC", venues: "blend, nonexistent", rebalanceBandBps: "50" },
        { venueRates }
      )
    ).toThrow(StrategyParamsError);

    expect(() =>
      resolveStrategy(YIELD_VENUE_ID, STRATEGY_VERSION_1, {
        asset: "USDC",
        venues: "blend",
        rebalanceBandBps: "50",
      })
    ).toThrow(StrategyParamsError);
  });

  it("populates accrual.venueRates from every rate:<venue> stream in resolveScenarioSources", async () => {
    const scenario = parseScenario(buildVenueScenario());
    const rows = buildHistoricalRows(scenario, {
      blend: "0.05",
      defindex: "0.08",
    });

    const sources = await resolveScenarioSources(scenario, {
      historicalData: rows,
      defiLlamaPools: [],
    });

    expect(sources.accrual?.venueRates?.blend?.annualRate?.toString()).toBe(
      "0.05"
    );
    expect(sources.accrual?.venueRates?.defindex?.annualRate?.toString()).toBe(
      "0.08"
    );
  });

  it("raises MissingSourceDataError when the declared rate stream is missing", async () => {
    const scenario = parseScenario(buildVenueScenario());
    const rows = buildHistoricalRows(scenario, {});

    await expect(
      resolveScenarioSources(scenario, {
        historicalData: rows,
        defiLlamaPools: [],
      })
    ).rejects.toThrow(MissingSourceDataError);
  });

  it("scenario with Blend at 5% and DeFindex at 8% beats cash-only buy-and-hold and includes venue yield in strategyEquity", async () => {
    const yieldScenarioInput = buildVenueScenario();
    const buyAndHoldScenarioInput = buildVenueScenario({
      strategyId: BUY_AND_HOLD_ID,
      params: { asset: "USDC" },
    });

    const parsedYield = parseScenario(yieldScenarioInput);
    const rows = buildHistoricalRows(parsedYield, {
      blend: "0.05",
      defindex: "0.08",
    });

    const yieldOutcome = await executeScenario(yieldScenarioInput, {
      historicalData: rows,
      defiLlamaPools: [],
    });
    const buyAndHoldOutcome = await executeScenario(buyAndHoldScenarioInput, {
      historicalData: rows,
      defiLlamaPools: [],
    });

    expect(yieldOutcome.ok).toBe(true);
    expect(buyAndHoldOutcome.ok).toBe(true);
    if (!yieldOutcome.ok || !buyAndHoldOutcome.ok) return;

    const yieldResult = yieldOutcome.value.result;
    const bhResult = buyAndHoldOutcome.value.result;

    // Positive totalInterest, strictly greater than buy-and-hold (which only
    // earns cash interest on its unspent headroom at 5%).
    expect(yieldResult.totalInterest.toStroops()).toBeGreaterThan(0n);
    expect(yieldResult.totalInterest.toStroops()).toBeGreaterThan(
      bhResult.totalInterest.toStroops()
    );
    // strategyEquity includes the venue yield.
    expect(yieldResult.strategyEquity.toStroops()).toBeGreaterThan(
      yieldResult.initialCash.toStroops()
    );
    expect(yieldResult.strategyEquity.toStroops()).toBe(
      yieldResult.initialCash.add(yieldResult.totalInterest).toStroops()
    );
  });

  it("returns typed errors from executeScenario for unknown venue id and missing rate stream", async () => {
    const unknownVenueInput = buildVenueScenario({
      params: {
        asset: "USDC",
        venues: "blend, unknown-venue",
        rebalanceBandBps: "50",
      },
    });
    const parsed = parseScenario(unknownVenueInput);
    const rows = buildHistoricalRows(parsed, { blend: "0.05" });

    const unknownVenueOutcome = await executeScenario(unknownVenueInput, {
      historicalData: rows,
      defiLlamaPools: [],
    });
    expect(unknownVenueOutcome.ok).toBe(false);
    if (!unknownVenueOutcome.ok) {
      expect(unknownVenueOutcome.error.kind).toBe("strategy-params");
    }

    const missingRateOutcome = await executeScenario(buildVenueScenario(), {
      historicalData: buildHistoricalRows(parsed, {}),
      defiLlamaPools: [],
    });
    expect(missingRateOutcome.ok).toBe(false);
    if (!missingRateOutcome.ok) {
      expect(missingRateOutcome.error.kind).toBe("source");
    }
  });

  it("equal inputs give equal results", async () => {
    const input = buildVenueScenario();
    const parsed = parseScenario(input);
    const rows = buildHistoricalRows(parsed, {
      blend: "0.05",
      defindex: "0.08",
    });

    const a = await executeScenario(input, {
      historicalData: rows,
      defiLlamaPools: [],
    });
    const b = await executeScenario(input, {
      historicalData: rows,
      defiLlamaPools: [],
    });

    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (!a.ok || !b.ok) return;

    expect(serializeSnapshots(a.value.result.snapshots)).toBe(
      serializeSnapshots(b.value.result.snapshots)
    );
    expect(a.value.result.totalInterest.toStroops()).toBe(
      b.value.result.totalInterest.toStroops()
    );
    expect(a.value.result.strategyEquity.toStroops()).toBe(
      b.value.result.strategyEquity.toStroops()
    );
  });

  it("handles hourly step sizes deterministically", () => {
    const venueRates: Record<VenueId, VenueYieldRate> = {
      blend: { annualRate: FixedPointDecimal.fromString("0.05") },
      defindex: { annualRate: FixedPointDecimal.fromString("0.08") },
    };
    const config = {
      clock: new SimulationClock({
        start: START,
        end: START + 24 * ONE_HOUR_MS,
        stepMs: ONE_HOUR_MS,
      }),
      assets: ["USDC"] as const,
      prices: USDC_FEED,
      strategyConfig: {
        asset: "USDC" as const,
        venues: ["blend", "defindex"],
        rebalanceBandBps: 50,
        venueRates,
      },
      initialCash: FixedPointDecimal.fromString("10000"),
      accrual: { venueRates },
    };

    const r1 = runBacktest({ ...config, strategy: new YieldVenueStrategy() });
    const r2 = runBacktest({ ...config, strategy: new YieldVenueStrategy() });
    expect(serializeSnapshots(r1.snapshots)).toBe(
      serializeSnapshots(r2.snapshots)
    );
  });
});
