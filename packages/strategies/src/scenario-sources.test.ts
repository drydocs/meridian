import { describe, expect, it, vi } from "vitest";

import {
  MissingSourceDataError,
  resolveScenarioSources,
} from "./scenario-sources";
import { parseScenario } from "./scenario";
import { runBacktest } from "./backtest/runner";
import { DeltaNeutralStrategy } from "./delta-neutral";
import { scenarioClock, scenarioDeltaNeutralConfig } from "./regime-scenarios";
import { FixedPointDecimal, type AssetSymbol } from "./types";
import type { HistoricalRow } from "./historical-loader";
import type { DefiLlamaPool } from "@meridian/stellar-sdk-helpers";

const BASE_SCENARIO_INPUT = {
  window: {
    start: "2024-01-01T00:00:00Z",
    end: "2024-01-01T04:00:00Z",
    step: "PT1H",
  },
  assets: ["USDC", "EURC"],
  source: { price: "horizon", rate: "blend" },
  startingCapital: "10000.0000000",
  strategy: {
    id: "delta-neutral",
    version: "1.0.0",
    params: {
      "market.regime": "ranging",
      "market.startPrice": "1.0000000",
      "market.drift": "0.0000000",
      "market.volatility": "0.0100000",
      "market.fundingRatePerSecond": "0.0000010",
      "market.neutralityBandBps": "50",
      "market.targetLeverage": "2.0000000",
    },
  },
  seed: "seed-deterministic-1025",
} as const;

function makeHistoricalRows(): HistoricalRow[] {
  const timestamps = [
    Date.parse("2024-01-01T00:00:00Z"),
    Date.parse("2024-01-01T01:00:00Z"),
    Date.parse("2024-01-01T02:00:00Z"),
    Date.parse("2024-01-01T03:00:00Z"),
    Date.parse("2024-01-01T04:00:00Z"),
  ];

  const rows: HistoricalRow[] = [];
  for (const t of timestamps) {
    rows.push({
      asset: "USDC",
      timestamp: t,
      price: "1.0000000",
      kind: "price",
    });
    rows.push({
      asset: "EURC",
      timestamp: t,
      price: "1.0850000",
      kind: "price",
    });
    rows.push({
      asset: "blend",
      timestamp: t,
      rate: "0.0525000",
      kind: "rate",
    });
    rows.push({
      asset: "defindex",
      timestamp: t,
      rate: "0.0480000",
      kind: "rate",
    });
  }
  return rows;
}

const MOCK_LLAMA_POOLS: DefiLlamaPool[] = [
  {
    pool: "pool-usdc-stellar",
    project: "blend",
    symbol: "USDC",
    tvlUsd: 5_000_000,
    apy: 5.25,
    apyPct1D: 0.1,
    apyPct7D: 0.2,
    apyPct30D: 0.5,
    poolMeta: null,
    stablecoin: true,
    chain: "Stellar",
  },
  {
    pool: "pool-eurc-stellar",
    project: "defindex",
    symbol: "EURC",
    tvlUsd: 2_500_000,
    apy: 4.8,
    apyPct1D: 0.1,
    apyPct7D: 0.1,
    apyPct30D: 0.4,
    poolMeta: null,
    stablecoin: true,
    chain: "Stellar",
  },
];

describe("scenario-sources resolver (#1025)", () => {
  it("resolves horizon price source and blend rate source into executable feeds", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      source: { price: "horizon", rate: "blend" },
    });
    const rows = makeHistoricalRows();

    const resolved = await resolveScenarioSources(scenario, {
      historicalData: rows,
    });

    expect(resolved.prices).toBeDefined();
    expect(resolved.accrual).toBeDefined();
    expect(resolved.accrual?.cashRateSeries).toBeDefined();
    expect(resolved.accrual?.cashRateSeries?.length).toBeGreaterThan(1);
    expect(resolved.accrual?.cashRateAnnual).toBeUndefined();
    expect(resolved.accrual?.cashRatePerSecond).toBeUndefined();
    // Blend and DeFindex are lending/vault rate sources that accrue cash interest,
    // not perpetual funding rates, so fundingRate is omitted.
    expect(resolved.accrual?.fundingRate).toBeUndefined();

    // Verify spot price for both assets
    const startTs = Date.parse(scenario.window.start);
    expect(resolved.prices.getSpotPrice("USDC", startTs).toString()).toBe("1");
    expect(resolved.prices.getSpotPrice("EURC", startTs).toString()).toBe(
      "1.085"
    );
  });

  it("resolves defillama price source and defindex rate source using real price data and pool APY", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      source: { price: "defillama", rate: "defindex" },
    });

    // Provide real recorded price points across the window, letting rate resolve from pool
    const priceOnlyRows = makeHistoricalRows().filter(
      (r) => r.kind === "price"
    );

    const resolved = await resolveScenarioSources(scenario, {
      historicalData: priceOnlyRows,
      defiLlamaPools: MOCK_LLAMA_POOLS,
    });

    expect(resolved.prices).toBeDefined();
    expect(resolved.accrual).toBeDefined();
    expect(resolved.accrual?.cashRateAnnual).toBeDefined();
    expect(resolved.accrual?.fundingRate).toBeUndefined();

    const startTs = Date.parse(scenario.window.start);
    expect(resolved.prices.getSpotPrice("USDC", startTs).toString()).toBe("1");
    expect(resolved.prices.getSpotPrice("EURC", startTs).toString()).toBe(
      "1.085"
    );
  });

  it("produces feeds and rate inputs that runBacktest accepts and executes", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC"],
      source: { price: "horizon", rate: "blend" },
    });
    const rows = makeHistoricalRows();

    const resolved = await resolveScenarioSources(scenario, {
      historicalData: rows,
    });

    const clock = scenarioClock(scenario);
    const strategy = new DeltaNeutralStrategy();
    const config = scenarioDeltaNeutralConfig(scenario, resolved.prices);

    const result = runBacktest({
      clock,
      assets: ["USDC"] as AssetSymbol[],
      prices: resolved.prices,
      strategy,
      strategyConfig: config,
      initialCash: FixedPointDecimal.fromString(scenario.startingCapital),
      execution: resolved.execution,
      ...(resolved.accrual ? { accrual: resolved.accrual } : {}),
    });

    expect(result.strategyName).toBe("delta-neutral");
    expect(result.snapshots.length).toBeGreaterThan(0);
    expect(result.finalValue).toBeInstanceOf(FixedPointDecimal);
  });

  it("applies the scenario cost schedule to backtest fills", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC"],
      costs: { swapFeeRate: "0.01", networkFee: "0.1" },
    });
    const zeroCostScenario = parseScenario({
      ...scenario,
      costs: { swapFeeRate: "0", networkFee: "0" },
    });
    const resolved = await resolveScenarioSources(scenario, {
      historicalData: makeHistoricalRows(),
    });
    const zeroCostResolved = await resolveScenarioSources(zeroCostScenario, {
      historicalData: makeHistoricalRows(),
    });
    const strategy = new DeltaNeutralStrategy();
    const config = scenarioDeltaNeutralConfig(scenario, resolved.prices);
    const zeroCostResult = runBacktest({
      clock: scenarioClock(zeroCostScenario),
      assets: ["USDC"] as AssetSymbol[],
      prices: zeroCostResolved.prices,
      strategy: new DeltaNeutralStrategy(),
      strategyConfig: scenarioDeltaNeutralConfig(
        zeroCostScenario,
        zeroCostResolved.prices
      ),
      initialCash: FixedPointDecimal.fromString(
        zeroCostScenario.startingCapital
      ),
      execution: zeroCostResolved.execution,
    });
    const result = runBacktest({
      clock: scenarioClock(scenario),
      assets: ["USDC"] as AssetSymbol[],
      prices: resolved.prices,
      strategy,
      strategyConfig: config,
      initialCash: FixedPointDecimal.fromString(scenario.startingCapital),
      execution: resolved.execution,
    });

    expect(resolved.execution.costSchedule?.swapFeeRate.toString()).toBe(
      "0.01"
    );
    expect(result.totalFees.toStroops()).toBeGreaterThan(0n);
    expect(result.finalValue.toStroops()).toBeLessThan(
      zeroCostResult.finalValue.toStroops()
    );
  });

  it("guarantees deterministic resolution and backtest replay over a fixed window", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      source: { price: "horizon", rate: "blend" },
    });
    const rows = makeHistoricalRows();

    const resolved1 = await resolveScenarioSources(scenario, {
      historicalData: rows,
    });
    const resolved2 = await resolveScenarioSources(scenario, {
      historicalData: rows,
    });

    const startTs = Date.parse(scenario.window.start);
    const endTs = Date.parse(scenario.window.end);

    expect(resolved1.prices.getSpotPrice("USDC", startTs).toStroops()).toBe(
      resolved2.prices.getSpotPrice("USDC", startTs).toStroops()
    );
    expect(resolved1.prices.getSpotPrice("USDC", endTs).toStroops()).toBe(
      resolved2.prices.getSpotPrice("USDC", endTs).toStroops()
    );
    expect(
      resolved1.accrual?.cashRateSeries?.map((p) => ({
        timestamp: p.timestamp,
        stroops: p.annualRate.toStroops(),
      }))
    ).toEqual(
      resolved2.accrual?.cashRateSeries?.map((p) => ({
        timestamp: p.timestamp,
        stroops: p.annualRate.toStroops(),
      }))
    );
  });

  it("accrues positive cash interest without truncation for realistic APY rates", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC"],
      source: { price: "horizon", rate: "blend" },
    });
    const rows = makeHistoricalRows();
    const resolved = await resolveScenarioSources(scenario, {
      historicalData: rows,
    });

    const clock = scenarioClock(scenario);
    // Use an idle strategy holding the initial cash to observe pure cash interest accrual
    const idleStrategy = {
      name: "idle-cash",
      init: () => undefined,
      step: () => undefined,
      rebalance: () => [],
      close: () => [],
    };

    const result = runBacktest({
      clock,
      assets: ["USDC"] as AssetSymbol[],
      prices: resolved.prices,
      strategy: idleStrategy,
      strategyConfig: null,
      initialCash: FixedPointDecimal.fromString(scenario.startingCapital),
      ...(resolved.accrual ? { accrual: resolved.accrual } : {}),
    });

    // 10,000 idle cash earning 5.25% APY over a 4 hour backtest window
    // must accrue positive interest (> 0) without truncating to 0 stroops
    expect(result.totalInterest.toStroops()).toBeGreaterThan(0n);
    // Since blend is a cash yield source rather than a perpetual funding source,
    // runner totalFunding is zero
    expect(result.totalFunding.toStroops()).toBe(0n);
  });

  it("uses the varying rate series with LOCF and produces different interest than a flat first-point run", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC"],
      source: { price: "horizon", rate: "blend" },
    });
    const startMs = Date.parse(scenario.window.start);
    const stepMs = 3_600_000;

    // Price rows covering all 5 ticks (0h..4h)
    const priceRows = makeHistoricalRows().filter(
      (r) => r.kind === "price" && r.asset === "USDC"
    );

    // Rate series that jumps from 5% at t=0h to 20% at t=2h (carried forward through t=4h)
    const varyingRateRows: HistoricalRow[] = [
      {
        asset: "blend",
        timestamp: startMs,
        rate: "0.05",
        kind: "rate",
      },
      {
        asset: "blend",
        timestamp: startMs + 2 * stepMs,
        rate: "0.20",
        kind: "rate",
      },
      {
        asset: "blend",
        timestamp: startMs + 4 * stepMs,
        rate: "0.20",
        kind: "rate",
      },
    ];

    const resolved = await resolveScenarioSources(scenario, {
      historicalData: [...priceRows, ...varyingRateRows],
    });

    // All rate observations are preserved as a timestamped series
    expect(resolved.accrual?.cashRateSeries).toHaveLength(3);
    expect(resolved.accrual?.cashRateSeries?.[0]?.annualRate.toString()).toBe(
      "0.05"
    );
    expect(resolved.accrual?.cashRateSeries?.[1]?.annualRate.toString()).toBe(
      "0.2"
    );

    const idleStrategy = {
      name: "idle-cash",
      init: () => undefined,
      step: () => undefined,
      rebalance: () => [],
      close: () => [],
    };

    const varyingResult = runBacktest({
      clock: scenarioClock(scenario),
      assets: ["USDC"] as AssetSymbol[],
      prices: resolved.prices,
      strategy: idleStrategy,
      strategyConfig: null,
      initialCash: FixedPointDecimal.fromString(scenario.startingCapital),
      ...(resolved.accrual ? { accrual: resolved.accrual } : {}),
    });

    // Compare against a flat first-point run (direct cashRateAnnual = 0.05)
    const flatFirstPointResult = runBacktest({
      clock: scenarioClock(scenario),
      assets: ["USDC"] as AssetSymbol[],
      prices: resolved.prices,
      strategy: idleStrategy,
      strategyConfig: null,
      initialCash: FixedPointDecimal.fromString(scenario.startingCapital),
      accrual: { cashRateAnnual: FixedPointDecimal.fromString("0.05") },
    });

    expect(varyingResult.totalInterest.toStroops()).toBeGreaterThan(
      flatFirstPointResult.totalInterest.toStroops()
    );

    // Direct caller with flat cashRateAnnual matches a constant-rate series
    const constantSeriesResult = runBacktest({
      clock: scenarioClock(scenario),
      assets: ["USDC"] as AssetSymbol[],
      prices: resolved.prices,
      strategy: idleStrategy,
      strategyConfig: null,
      initialCash: FixedPointDecimal.fromString(scenario.startingCapital),
      accrual: {
        cashRateSeries: [
          {
            timestamp: startMs,
            annualRate: FixedPointDecimal.fromString("0.05"),
          },
        ],
      },
    });

    expect(constantSeriesResult.totalInterest.toStroops()).toBe(
      flatFirstPointResult.totalInterest.toStroops()
    );
  });

  it("fails loudly when declared price source has no data for an asset in window", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC", "EURC"],
      source: { price: "horizon", rate: "blend" },
    });
    // Rows missing EURC
    const rowsWithoutEurc = makeHistoricalRows().filter(
      (r) => r.asset !== "EURC"
    );

    let caughtError: unknown;
    try {
      await resolveScenarioSources(scenario, {
        historicalData: rowsWithoutEurc,
      });
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(MissingSourceDataError);
    const missingErr = caughtError as MissingSourceDataError;
    // Acceptance criterion: error explicitly names the asset and the window
    expect(missingErr.asset).toBe("EURC");
    expect(missingErr.window.start).toBe(scenario.window.start);
    expect(missingErr.window.end).toBe(scenario.window.end);
    expect(missingErr.source).toBe("horizon");
    expect(missingErr.message).toContain("EURC");
    expect(missingErr.message).toContain(scenario.window.start);
    expect(missingErr.message).toContain(scenario.window.end);
  });

  it("fails loudly when recorded price data does not span the full scenario window", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC"],
      source: { price: "horizon", rate: "blend" },
    });
    // Missing end timestamp
    const partialRows = makeHistoricalRows().filter(
      (r) => Number(r.timestamp) < Date.parse("2024-01-01T04:00:00Z")
    );

    let caughtError: unknown;
    try {
      await resolveScenarioSources(scenario, {
        historicalData: partialRows,
      });
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(MissingSourceDataError);
    const missingErr = caughtError as MissingSourceDataError;
    expect(missingErr.asset).toBe("USDC");
    expect(missingErr.window.start).toBe(scenario.window.start);
    expect(missingErr.window.end).toBe(scenario.window.end);
    expect(missingErr.message).toContain("USDC");
    expect(missingErr.message).toContain(scenario.window.start);
  });

  it("fails loudly when recorded rate series does not span the full scenario window", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      source: { price: "horizon", rate: "blend" },
    });
    // Rate points only present for the first timestamp (does not cover full window)
    const partialRows: HistoricalRow[] = makeHistoricalRows().filter(
      (r) =>
        r.kind === "price" ||
        (r.kind === "rate" &&
          Number(r.timestamp) === Date.parse("2024-01-01T00:00:00Z"))
    );

    let caughtError: unknown;
    try {
      await resolveScenarioSources(scenario, {
        historicalData: partialRows,
      });
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(MissingSourceDataError);
    const missingErr = caughtError as MissingSourceDataError;
    expect(missingErr.source).toBe("blend");
    expect(missingErr.window.start).toBe(scenario.window.start);
    expect(missingErr.window.end).toBe(scenario.window.end);
  });

  it("fails loudly when declared rate source has no data", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC"],
      source: { price: "horizon", rate: "defindex" },
    });
    const rowsWithoutDefindex = makeHistoricalRows().filter(
      (r) => r.asset !== "defindex"
    );

    let caughtError: unknown;
    try {
      await resolveScenarioSources(scenario, {
        historicalData: rowsWithoutDefindex,
        defiLlamaPools: [],
      });
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(MissingSourceDataError);
    const missingErr = caughtError as MissingSourceDataError;
    expect(missingErr.source).toBe("defindex");
    expect(missingErr.window.start).toBe(scenario.window.start);
    expect(missingErr.window.end).toBe(scenario.window.end);
  });

  it("fails loudly when defillama price source only has pool APY/TVL metadata without real price observations", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["EURC"],
      source: { price: "defillama", rate: "defindex" },
    });

    let caughtError: unknown;
    try {
      await resolveScenarioSources(scenario, {
        defiLlamaPools: MOCK_LLAMA_POOLS,
      });
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(MissingSourceDataError);
    const missingErr = caughtError as MissingSourceDataError;
    expect(missingErr.asset).toBe("EURC");
    expect(missingErr.window.start).toBe(scenario.window.start);
    expect(missingErr.window.end).toBe(scenario.window.end);
    expect(missingErr.source).toBe("defillama");
  });

  it("uses recorded historical stream for defillama if provided in historicalData and respects defiLlamaPools: []", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC"],
      source: { price: "defillama", rate: "blend" },
    });
    const rows = makeHistoricalRows();
    const resolved = await resolveScenarioSources(scenario, {
      historicalData: rows,
      defiLlamaPools: [],
    });
    expect(
      resolved.prices
        .getSpotPrice("USDC", Date.parse(scenario.window.start))
        .toString()
    ).toBe("1");
  });

  it("fetches pools via fetchDeFiLlamaPools when defiLlamaPools is omitted and rate is needed", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC"],
      source: { price: "horizon", rate: "blend" },
    });
    const priceRowsOnly = makeHistoricalRows().filter(
      (r) => r.kind === "price"
    );
    const fetchMock = vi.fn().mockResolvedValue(MOCK_LLAMA_POOLS);
    const resolved = await resolveScenarioSources(scenario, {
      historicalData: priceRowsOnly,
      fetchDeFiLlamaPools: fetchMock,
    });
    expect(fetchMock).toHaveBeenCalled();
    expect(resolved.accrual?.cashRateAnnual).toBeDefined();
  });

  it("derives accrual rate from defillama pool APY when no historical rate stream is provided", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC"],
      source: { price: "horizon", rate: "blend" },
    });
    const priceRowsOnly = makeHistoricalRows().filter(
      (r) => r.kind === "price"
    );
    const resolved = await resolveScenarioSources(scenario, {
      historicalData: priceRowsOnly,
      defiLlamaPools: MOCK_LLAMA_POOLS,
    });
    expect(resolved.accrual?.cashRateAnnual).toBeDefined();
  });

  it("passes strict mode through to BacktestPriceFeed", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC"],
      source: { price: "horizon", rate: "blend" },
    });
    const rows = makeHistoricalRows();
    const resolved = await resolveScenarioSources(scenario, {
      historicalData: rows,
      strict: true,
    });
    expect(resolved.prices).toBeDefined();
  });

  it("passes a scenario carry-forward bound to BacktestPriceFeed", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC"],
      source: {
        price: "horizon",
        rate: "blend",
        maxCarryForwardMs: 30 * 60_000,
      },
    });
    const rows = makeHistoricalRows().filter(
      (row) =>
        row.kind !== "price" ||
        row.asset !== "USDC" ||
        row.timestamp !== Date.parse("2024-01-01T01:00:00Z")
    );
    const resolved = await resolveScenarioSources(scenario, {
      historicalData: rows,
    });

    expect(() =>
      resolved.prices.getSpotPrice("USDC", Date.parse("2024-01-01T01:30:00Z"))
    ).toThrow("maxCarryForwardMs");
  });

  it("throws on unsupported price source", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
    });
    const corrupt = {
      ...scenario,
      source: {
        ...scenario.source,
        price: "unsupported" as unknown as typeof scenario.source.price,
      },
    };
    await expect(resolveScenarioSources(corrupt)).rejects.toThrow(
      "Unsupported price source"
    );
  });

  it("does not perform network calls at module load time", async () => {
    vi.resetModules?.();
    const originalFetch = globalThis.fetch;
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy;
    try {
      const mod = await import("./scenario-sources");
      expect(mod.resolveScenarioSources).toBeDefined();
      expect(mod.MissingSourceDataError).toBeDefined();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("scenario-sources hedge stream resolution", () => {
  const TIMESTAMPS = [
    Date.parse("2024-01-01T00:00:00Z"),
    Date.parse("2024-01-01T01:00:00Z"),
    Date.parse("2024-01-01T02:00:00Z"),
    Date.parse("2024-01-01T03:00:00Z"),
    Date.parse("2024-01-01T04:00:00Z"),
  ];

  function makeSpotAndHedgeRows(
    spotPrices: readonly string[],
    hedgePrices?: readonly string[]
  ): HistoricalRow[] {
    const rows: HistoricalRow[] = [];
    TIMESTAMPS.forEach((timestamp, index) => {
      rows.push({
        asset: "USDC",
        timestamp,
        price: spotPrices[index]!,
        kind: "price",
      });
      if (hedgePrices && hedgePrices[index] !== undefined) {
        rows.push({
          asset: "hedge:USDC",
          timestamp,
          price: hedgePrices[index]!,
          kind: "price",
        });
      }
      rows.push({
        asset: "blend",
        timestamp,
        rate: "0.0525000",
        kind: "rate",
      });
    });
    return rows;
  }

  it("omits hedgePrices and realizes zero basis by default when source.hedge is not declared", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC"],
      source: { price: "horizon", rate: "blend" },
    });
    const rows = makeSpotAndHedgeRows([
      "1.0000000",
      "1.0000000",
      "1.0000000",
      "1.0000000",
      "1.0000000",
    ]);

    const resolved = await resolveScenarioSources(scenario, {
      historicalData: rows,
    });
    expect(resolved.hedgePrices).toBeUndefined();

    const strategy = new DeltaNeutralStrategy();
    const config = scenarioDeltaNeutralConfig(
      scenario,
      resolved.prices,
      resolved.hedgePrices
    );
    expect(config.hedgeFeed).toBeUndefined();

    runBacktest({
      clock: scenarioClock(scenario),
      assets: ["USDC"] as AssetSymbol[],
      prices: resolved.prices,
      strategy,
      strategyConfig: config,
      initialCash: FixedPointDecimal.fromString(scenario.startingCapital),
      ...(resolved.accrual ? { accrual: resolved.accrual } : {}),
    });

    expect(strategy.basisPnl.toStroops()).toBe(0n);
  });

  it("resolves a distinct hedge feed and realizes positive basis PnL when hedge converges toward spot", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC"],
      source: { price: "horizon", hedge: "defillama", rate: "blend" },
    });
    // Spot flat at 1.00; hedge enters at 1.02 (basis = -0.02) and closes at 1.00 (basis = 0.00) -> positive basis PnL
    const rows = makeSpotAndHedgeRows(
      ["1.0000000", "1.0000000", "1.0000000", "1.0000000", "1.0000000"],
      ["1.0200000", "1.0150000", "1.0100000", "1.0050000", "1.0000000"]
    );

    const resolved = await resolveScenarioSources(scenario, {
      historicalData: rows,
    });
    expect(resolved.hedgePrices).toBeDefined();
    expect(resolved.hedgePrices).not.toBe(resolved.prices);
    expect(
      resolved.hedgePrices!.getSpotPrice("USDC", TIMESTAMPS[0]!).toString()
    ).toBe("1.02");

    const strategy = new DeltaNeutralStrategy();
    const config = scenarioDeltaNeutralConfig(
      scenario,
      resolved.prices,
      resolved.hedgePrices
    );
    expect(config.hedgeFeed).toBe(resolved.hedgePrices);

    runBacktest({
      clock: scenarioClock(scenario),
      assets: ["USDC"] as AssetSymbol[],
      prices: resolved.prices,
      strategy,
      strategyConfig: config,
      initialCash: FixedPointDecimal.fromString(scenario.startingCapital),
      ...(resolved.accrual ? { accrual: resolved.accrual } : {}),
    });

    expect(strategy.basisPnl.toStroops()).toBeGreaterThan(0n);
  });

  it("realizes negative basis PnL when hedge diverges above spot", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC"],
      source: { price: "horizon", hedge: "defillama", rate: "blend" },
    });
    // Spot flat at 1.00; hedge enters at 1.00 (basis = 0.00) and closes at 1.02 (basis = -0.02) -> negative basis PnL
    const rows = makeSpotAndHedgeRows(
      ["1.0000000", "1.0000000", "1.0000000", "1.0000000", "1.0000000"],
      ["1.0000000", "1.0050000", "1.0100000", "1.0150000", "1.0200000"]
    );

    const resolved = await resolveScenarioSources(scenario, {
      historicalData: rows,
    });

    const strategy = new DeltaNeutralStrategy();
    const config = scenarioDeltaNeutralConfig(
      scenario,
      resolved.prices,
      resolved.hedgePrices
    );

    runBacktest({
      clock: scenarioClock(scenario),
      assets: ["USDC"] as AssetSymbol[],
      prices: resolved.prices,
      strategy,
      strategyConfig: config,
      initialCash: FixedPointDecimal.fromString(scenario.startingCapital),
      ...(resolved.accrual ? { accrual: resolved.accrual } : {}),
    });

    expect(strategy.basisPnl.toStroops()).toBeLessThan(0n);
  });

  it("fails before the run with MissingSourceDataError when declared hedge source has missing data", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC"],
      source: { price: "horizon", hedge: "defillama", rate: "blend" },
    });
    const rowsWithoutHedge = makeSpotAndHedgeRows([
      "1.0000000",
      "1.0000000",
      "1.0000000",
      "1.0000000",
      "1.0000000",
    ]);

    await expect(
      resolveScenarioSources(scenario, { historicalData: rowsWithoutHedge })
    ).rejects.toThrow(MissingSourceDataError);
  });

  it("fails before the run with MissingSourceDataError when hedge data does not span the scenario window", async () => {
    const scenario = parseScenario({
      ...BASE_SCENARIO_INPUT,
      assets: ["USDC"],
      source: { price: "horizon", hedge: "defillama", rate: "blend" },
    });
    // Hedge stream ends early (missing final timestamp)
    const rows = makeSpotAndHedgeRows(
      ["1.0000000", "1.0000000", "1.0000000", "1.0000000", "1.0000000"],
      ["1.0200000", "1.0150000", "1.0100000"]
    );

    await expect(
      resolveScenarioSources(scenario, { historicalData: rows })
    ).rejects.toThrow(MissingSourceDataError);
  });
});
