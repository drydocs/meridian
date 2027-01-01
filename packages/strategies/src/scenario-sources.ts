/**
 * Scenario price and rate sources resolver (#1025).
 *
 * Connects Scenario declarative sources ({ price: "horizon" | "defillama", rate: "blend" | "defindex" })
 * and windows with the concrete PriceFeed and AccrualConfig required by runBacktest.
 *
 * Code standard: NO network call occurs at module load time.
 */

import { BacktestPriceFeed, type BacktestPriceFeedOptions } from "./feeds";
import {
  FixedPointDecimal,
  type AssetSymbol,
  type BacktestPricePoint,
  type PriceFeed,
} from "./types";
import {
  durationToMilliseconds,
  scenarioCostSchedule,
  type Scenario,
} from "./scenario";
import {
  loadHistoricalSeries,
  type HistoricalInput,
  type LoadedStream,
} from "./historical-loader";
import type {
  AccrualConfig,
  CashRatePoint,
  ExecutionConfig,
} from "./backtest/runner";
import type { DefiLlamaPool } from "@meridian/stellar-sdk-helpers";
import { isRegimeScenario, scenarioPriceFeed } from "./regime-scenarios";

import { MissingSourceDataError } from "./source-error";
export { MissingSourceDataError } from "./source-error";
import { HorizonHistoryClient } from "./history/horizon-history";
import { DeFiLlamaHistoryClient } from "./history/defillama-history";
import type { HistoryPoint } from "./history/client";

/**
 * Concrete feeds and configuration resolved from a scenario.
 */
export interface ResolvedScenarioSources {
  readonly prices: PriceFeed;
  readonly hedgePrices?: PriceFeed;
  readonly accrual?: AccrualConfig;
  readonly execution: ExecutionConfig;
  /** Prepared snapshots with provider provenance; absent for caller-supplied data. */
  readonly history?: Readonly<Record<string, readonly HistoryPoint[]>>;
}

/**
 * Options configuring scenario sources resolution.
 */
export interface ResolveScenarioSourcesOptions {
  /**
   * Pre-recorded historical rows or stream map (per #865).
   * Used for "horizon" and "defillama" recorded prices and protocol rate streams.
   */
  readonly historicalData?: HistoricalInput;
  /** Reuse these instances across resolutions to replay cached provider snapshots. */
  readonly historyClients?: {
    readonly horizon?: HorizonHistoryClient;
    readonly defillama?: DeFiLlamaHistoryClient;
  };

  /**
   * Optional custom loader for DeFiLlama pools.
   * If omitted and pools are required, dynamically invokes getStellarStablecoinPools() on demand.
   */
  readonly fetchDeFiLlamaPools?: () => Promise<DefiLlamaPool[]>;

  /**
   * Optional manual pools list for DeFiLlama to bypass live network entirely.
   * An explicit empty array `[]` will be respected and will not trigger live network calls.
   */
  readonly defiLlamaPools?: readonly DefiLlamaPool[];

  /**
   * Cadence in milliseconds for pricing points. If omitted, derived from scenario.window.step.
   */
  readonly intervalMs?: number;

  /**
   * Scale for fixed-point parsing. Defaults to 7.
   */
  readonly scale?: number;

  /**
   * Whether the returned BacktestPriceFeed requires exact timestamp hits (strict mode).
   */
  readonly strict?: boolean;
}

/**
 * Resolves a scenario's declared price and rate sources into a concrete
 * PriceFeed and AccrualConfig ready for runBacktest.
 *
 * Guarantees:
 * 1. Deterministic output for identical scenario inputs and data.
 * 2. Strict validation: throws MissingSourceDataError naming asset and window if data is absent.
 * 3. Lazy network access: zero network calls happen at module load time.
 * 4. High precision: cash accrual maintains annualized rate to avoid zero-truncation.
 */
export async function resolveScenarioSources(
  scenario: Scenario,
  options: ResolveScenarioSourcesOptions = {}
): Promise<ResolvedScenarioSources> {
  if (
    isRegimeScenario(scenario) &&
    scenario.source.price === "horizon" &&
    options.historicalData === undefined &&
    options.historyClients === undefined &&
    options.defiLlamaPools === undefined &&
    options.fetchDeFiLlamaPools === undefined
  ) {
    return {
      prices: scenarioPriceFeed(scenario),
      execution: { costSchedule: scenarioCostSchedule(scenario) },
    };
  }

  const windowStartMs = Date.parse(scenario.window.start);
  const windowEndMs = Date.parse(scenario.window.end);
  const stepMs =
    options.intervalMs ?? durationToMilliseconds(scenario.window.step);
  const scale = options.scale ?? 7;

  // Fetch once during preparation; the runner only sees frozen historical data.
  let historicalData = options.historicalData;
  const history: Record<string, readonly HistoryPoint[]> = {};
  if (historicalData === undefined) {
    const clients = {
      horizon: options.historyClients?.horizon ?? new HorizonHistoryClient(),
      defillama:
        options.historyClients?.defillama ?? new DeFiLlamaHistoryClient(),
    };
    const window = {
      startMs: windowStartMs,
      endMs: windowEndMs,
      stepMs,
      scale,
    };
    const streams: Record<
      string,
      import("./historical-loader").HistoricalStream
    > = {};
    for (const [kind, source] of [
      ["price", scenario.source.price],
      ["hedge", scenario.source.hedge],
    ] as const) {
      if (source === undefined) continue;
      if (source !== "horizon" && source !== "defillama")
        throw new Error(`Unsupported ${kind} source: ${source}`);
      for (const asset of scenario.assets) {
        const key =
          kind === "hedge" ? `price:hedge:${asset}` : `price:${asset}`;
        const points = await clients[source].getPrices({ ...window, asset });
        history[key] = points;
        streams[key] = {
          asset,
          kind: "price",
          points: points.map((p) => ({
            timestamp: p.timestampMs,
            value: p.value.toString(),
          })),
        };
      }
    }
    const asset = scenario.assets[0]!;
    const key = `rate:${scenario.source.rate}`;
    const points = await clients.defillama.getRates(
      { ...window, asset },
      scenario.source.rate
    );
    history[key] = points;
    streams[key] = {
      asset,
      kind: "rate",
      points: points.map((p) => ({
        timestamp: p.timestampMs,
        value: p.value.toString(),
      })),
    };
    historicalData = { streams };
  }
  let loadedSeries: Record<string, LoadedStream> = {};
  if (historicalData !== undefined) {
    loadedSeries = loadHistoricalSeries(historicalData, {
      intervalMs: stepMs,
      scale,
      onOutOfOrder: "sort",
      onDuplicate: "last",
    });
  }

  // 2. Resolve the spot and (optional) hedge price feeds. Both come from
  // prepared historical series, so they share one builder.
  const feedOptions: BacktestPriceFeedOptions | undefined =
    options.strict !== undefined ? { strict: options.strict } : undefined;

  /**
   * Builds a feed from the loaded series, one per scenario asset. A series
   * must exist and span the whole scenario window, otherwise the run fails
   * before it starts with a MissingSourceDataError.
   */
  const buildFeed = (
    kind: "price" | "hedge",
    source: string,
    seriesKeys: (asset: string) => readonly string[]
  ): PriceFeed => {
    const prefix = kind === "hedge" ? "hedge " : "";
    const feedMap = new Map<AssetSymbol, BacktestPricePoint[]>();

    for (const asset of scenario.assets) {
      const stream = seriesKeys(asset)
        .map((key) => loadedSeries[key])
        .find((candidate) => candidate !== undefined);

      if (!stream || stream.series.points.length === 0) {
        throw new MissingSourceDataError({
          asset,
          window: { start: scenario.window.start, end: scenario.window.end },
          source,
          message: `${source} ${prefix}price data missing for asset "${asset}" across window ${scenario.window.start} to ${scenario.window.end}`,
        });
      }

      // Ensure real price points fully cover the scenario window
      const points = stream.series.points;
      const minTimestamp = points[0]!.timestampMs;
      const maxTimestamp = points[points.length - 1]!.timestampMs;

      if (minTimestamp > windowStartMs || maxTimestamp < windowEndMs) {
        throw new MissingSourceDataError({
          asset,
          window: { start: scenario.window.start, end: scenario.window.end },
          source,
          message: `${source} ${prefix}recorded series for asset "${asset}" covers ${new Date(minTimestamp).toISOString()} to ${new Date(maxTimestamp).toISOString()}, which does not fully span scenario window ${scenario.window.start} to ${scenario.window.end}`,
        });
      }

      feedMap.set(
        asset as AssetSymbol,
        points.map((p) => ({
          timestamp: p.timestampMs,
          price: FixedPointDecimal.fromString(p.value.toString()),
        }))
      );
    }

    return new BacktestPriceFeed(feedMap, feedOptions);
  };

  let priceFeed: PriceFeed;
  const priceSource = scenario.source.price;

  if (priceSource === "horizon" || priceSource === "defillama") {
    // Both sources replay prepared price observations.
    // Spot series are named "price:<asset>", "<asset>" or "price:<ASSET>".
    priceFeed = buildFeed("price", priceSource, (asset) => [
      `price:${asset}`,
      asset,
      `price:${asset.toUpperCase()}`,
    ]);
  } else {
    throw new Error(`Unsupported price source: ${priceSource}`);
  }

  // The hedge leg's prices are read from price rows whose `asset` is
  // "hedge:<asset>" in `historicalData` (the loader names that series
  // "price:hedge:<asset>"), one per scenario asset, with the same loader and
  // the same window coverage rules as the spot series.
  let hedgeFeed: PriceFeed | undefined;
  const hedgeSource = scenario.source.hedge;

  if (hedgeSource !== undefined) {
    if (hedgeSource === "horizon" || hedgeSource === "defillama") {
      hedgeFeed = buildFeed("hedge", hedgeSource, (asset) => [
        `price:hedge:${asset}`,
      ]);
    } else {
      throw new Error(`Unsupported hedge source: ${hedgeSource}`);
    }
  }

  // 3. Resolve Rate Source & Accrual Config
  const rateSource = scenario.source.rate;
  let accrualConfig: AccrualConfig | undefined;

  // Search loaded historical rate streams
  let rateSeries: CashRatePoint[] | undefined;

  // Check rate streams in order: "rate:<source>", "rate:<source>:<asset>", "<source>", etc.
  for (const key of Object.keys(loadedSeries)) {
    if (
      key === `rate:${rateSource}` ||
      key.startsWith(`rate:${rateSource}:`) ||
      key === rateSource
    ) {
      const stream = loadedSeries[key];
      if (stream && stream.series.points.length > 0) {
        const points = stream.series.points;
        const minTimestamp = points[0]!.timestampMs;
        const maxTimestamp = points[points.length - 1]!.timestampMs;

        // Verify that rate stream covers the scenario window
        if (minTimestamp > windowStartMs || maxTimestamp < windowEndMs) {
          const targetAsset = scenario.assets[0] ?? "USDC";
          throw new MissingSourceDataError({
            asset: targetAsset,
            window: { start: scenario.window.start, end: scenario.window.end },
            source: rateSource,
            message: `Rate recorded series for source "${rateSource}" covers ${new Date(minTimestamp).toISOString()} to ${new Date(maxTimestamp).toISOString()}, which does not fully span scenario window ${scenario.window.start} to ${scenario.window.end}`,
          });
        }

        rateSeries = points.map((p) => ({
          timestamp: p.timestampMs,
          annualRate: FixedPointDecimal.fromString(p.value.toString()),
        }));
        break;
      }
    }
  }

  // If rate data was found from historical series, configure accrual without touching pool network
  if (rateSeries) {
    accrualConfig = {
      cashRateSeries: rateSeries,
    };
  } else {
    // Check DeFiLlama pool APY if available
    let pools: readonly DefiLlamaPool[];
    if (options.defiLlamaPools !== undefined) {
      pools = options.defiLlamaPools;
    } else if (options.fetchDeFiLlamaPools) {
      pools = await options.fetchDeFiLlamaPools();
    } else {
      // Lazy import to guarantee zero module-load network calls
      const { getStellarStablecoinPools } =
        await import("@meridian/stellar-sdk-helpers");
      pools = await getStellarStablecoinPools();
    }

    const pool = pools.find(
      (p) =>
        p.project.toLowerCase() === rateSource.toLowerCase() ||
        p.symbol.toUpperCase() === rateSource.toUpperCase()
    );

    if (pool && typeof pool.apy === "number") {
      const annualFraction = (pool.apy / 100).toFixed(7);
      const annualDecimal = FixedPointDecimal.fromString(annualFraction);
      accrualConfig = {
        cashRateAnnual: annualDecimal,
      };
    }
  }

  // If no rate data found for declared source
  if (!accrualConfig) {
    const targetAsset = scenario.assets[0] ?? "USDC";
    throw new MissingSourceDataError({
      asset: targetAsset,
      window: { start: scenario.window.start, end: scenario.window.end },
      source: rateSource,
      message: `No rate data available for source "${rateSource}" across window ${scenario.window.start} to ${scenario.window.end}`,
    });
  }

  return {
    prices: priceFeed,
    ...(options.historicalData === undefined
      ? { history: Object.freeze(history) }
      : {}),
    ...(hedgeFeed ? { hedgePrices: hedgeFeed } : {}),
    accrual: accrualConfig,
    execution: { costSchedule: scenarioCostSchedule(scenario) },
  };
}
