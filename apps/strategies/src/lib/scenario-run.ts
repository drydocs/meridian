import {
  FixedPointDecimal,
  InvalidClockConfigError,
  KNOWN_ASSET_SYMBOLS,
  ScenarioValidationError,
  buildRegimeScenario,
  executeScenario,
  generateGbmPath,
  parseScenario,
  scenarioClock,
  seedToBigInt,
} from "@meridian/strategies";
import type {
  AssetSymbol,
  BacktestResult,
  HistoricalRow,
  MarketRegime,
  Scenario,
  ScenarioExecutionError,
  SimulationClock,
} from "@meridian/strategies";

/** Per-asset GBM parameters for a synthetic market recording. */
export interface AssetMarketModel {
  readonly startPrice: string;
  /** Drift per step. */
  readonly drift: string;
  /** Volatility per step. */
  readonly volatility: string;
}

/**
 * Market model the in-app synthetic recording is generated from. The scenario
 * schema has no synthetic source, so the price paths and cash rate live here
 * rather than in `strategy.params`, which the registry validates strictly.
 */
export interface SyntheticMarket {
  readonly regime: MarketRegime;
  /** Annualized cash rate recorded for the scenario's rate source. */
  readonly cashRateAnnual: string;
  readonly assets: Readonly<Record<AssetSymbol, AssetMarketModel>>;
}

/** Everything a downstream view needs to render or replay a completed run. */
export interface ScenarioRun {
  readonly scenario: Scenario;
  readonly market: SyntheticMarket;
  readonly result: BacktestResult;
}

export type ScenarioRunError = ScenarioExecutionError;

export type ScenarioRunOutcome =
  | { readonly ok: true; readonly run: ScenarioRun }
  | { readonly ok: false; readonly error: ScenarioRunError };

/**
 * Upper bound on ticks for one worker run. The built-in regimes use 24;
 * anything near this limit is a mistyped window or step, not a real request.
 */
export const MAX_SYNTHETIC_STEPS = 5_000;

export const FIXED_POINT_PATTERN = /^-?\d+(?:\.\d{1,7})?$/;
const CASH_RATE_PATTERN = /^\d+(?:\.\d{1,7})?$/;

const REGIME_PARAM = {
  startPrice: "market.startPrice",
  drift: "market.drift",
  volatility: "market.volatility",
} as const;

export function regimeAssetModel(regime: MarketRegime): AssetMarketModel {
  const params = buildRegimeScenario(regime).strategy.params;
  const read = (key: string): string => {
    const value = params[key];
    if (value === undefined) {
      throw new Error(`regime scenario '${regime}' is missing "${key}"`);
    }
    return value;
  };
  return {
    startPrice: read(REGIME_PARAM.startPrice),
    drift: read(REGIME_PARAM.drift),
    volatility: read(REGIME_PARAM.volatility),
  };
}

/**
 * The price model of one engine regime scenario. Regime scenarios carry their
 * market inputs in `strategy.params`, which the registry rejects, so only the
 * market half is reused here and the strategy is configured by the form.
 */
export function regimeMarket(
  regime: MarketRegime,
  cashRateAnnual: string
): SyntheticMarket {
  const model = regimeAssetModel(regime);
  const assets = Object.fromEntries(
    KNOWN_ASSET_SYMBOLS.map((asset) => [asset, { ...model }])
  ) as Record<AssetSymbol, AssetMarketModel>;
  return {
    regime,
    cashRateAnnual,
    assets,
  };
}

/** Validates cash rate and per-asset GBM parameters for the scenario assets. */
export function validateMarket(
  market: SyntheticMarket,
  assets: readonly AssetSymbol[]
): Record<string, string> {
  const fields: Record<string, string> = {};
  if (!CASH_RATE_PATTERN.test(market.cashRateAnnual)) {
    fields["market.cashRateAnnual"] =
      "market.cashRateAnnual: must be a non-negative decimal fraction with at most 7 decimal places (e.g. 0.05)";
  }
  for (const asset of assets) {
    const model = market.assets[asset];
    if (!model || !FIXED_POINT_PATTERN.test(model.startPrice)) {
      fields[`market.${asset}.startPrice`] =
        `market.${asset}.startPrice: must be a positive decimal with at most 7 decimal places`;
    } else if (
      FixedPointDecimal.fromString(model.startPrice).toStroops() <= 0n
    ) {
      fields[`market.${asset}.startPrice`] =
        `market.${asset}.startPrice: must be greater than zero`;
    }

    if (!model || !FIXED_POINT_PATTERN.test(model.drift)) {
      fields[`market.${asset}.drift`] =
        `market.${asset}.drift: must be a decimal with at most 7 decimal places`;
    }

    if (!model || !FIXED_POINT_PATTERN.test(model.volatility)) {
      fields[`market.${asset}.volatility`] =
        `market.${asset}.volatility: must be a non-negative decimal with at most 7 decimal places`;
    } else if (
      FixedPointDecimal.fromString(model.volatility).toStroops() < 0n
    ) {
      fields[`market.${asset}.volatility`] =
        `market.${asset}.volatility: must be non-negative`;
    }
  }
  return fields;
}

/**
 * A recorded-data stand-in for the scenario's declared sources: one seeded GBM
 * path per asset and a flat rate stream for the rate source, both on the
 * scenario's own clock. Feeding it through `resolveScenarioSources` keeps the
 * app on the same resolution path a real recording would take.
 */
export function syntheticHistory(
  scenario: Scenario,
  assets: readonly AssetSymbol[],
  clock: SimulationClock,
  market: SyntheticMarket
): HistoricalRow[] {
  const rows: HistoricalRow[] = [];
  for (const asset of assets) {
    const model = market.assets[asset];
    const path = generateGbmPath({
      startPrice: model.startPrice,
      drift: model.drift,
      volatility: model.volatility,
      steps: clock.stepCount,
      seed: seedToBigInt(`${scenario.seed}:${asset}`),
    });
    path.forEach((price, index) => {
      rows.push({
        asset,
        timestamp: clock.timestampAt(index),
        price: price.toString(),
        kind: "price",
      });
    });
  }
  for (let index = 0; index <= clock.stepCount; index += 1) {
    rows.push({
      asset: scenario.source.rate,
      timestamp: clock.timestampAt(index),
      rate: market.cashRateAnnual,
      kind: "rate",
    });
  }
  return rows;
}

function validationError(fields: Record<string, string>): ScenarioRunError {
  return {
    kind: "validation",
    message: Object.values(fields).join("; "),
    fields,
  };
}

function fromScenarioValidation(
  error: ScenarioValidationError
): ScenarioRunError {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const field = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    fields[field] ??= `${field}: ${issue.message}`;
  }
  return { kind: "validation", message: error.message, fields };
}

const KNOWN_ASSETS: readonly string[] = KNOWN_ASSET_SYMBOLS;

function isAssetSymbol(value: string): value is AssetSymbol {
  return KNOWN_ASSETS.includes(value);
}

/**
 * Validates, resolves and runs one scenario against the synthetic market by
 * delegating end-to-end execution to {@link executeScenario}.
 */
export async function runScenario(
  input: unknown,
  market: SyntheticMarket
): Promise<ScenarioRunOutcome> {
  let scenario: Scenario;
  try {
    scenario = parseScenario(input);
  } catch (error) {
    if (error instanceof ScenarioValidationError) {
      return { ok: false, error: fromScenarioValidation(error) };
    }
    throw error;
  }

  const unsupported = scenario.assets.filter((asset) => !isAssetSymbol(asset));
  if (unsupported.length > 0) {
    return {
      ok: false,
      error: validationError({
        assets: `assets: no synthetic price model for ${unsupported.join(", ")}. Supported: ${KNOWN_ASSETS.join(", ")}`,
      }),
    };
  }
  const assets = scenario.assets.filter(isAssetSymbol);

  const marketErrors = validateMarket(market, assets);
  if (Object.keys(marketErrors).length > 0) {
    return { ok: false, error: validationError(marketErrors) };
  }

  let clock: SimulationClock;
  try {
    clock = scenarioClock(scenario);
  } catch (error) {
    if (error instanceof InvalidClockConfigError) {
      return {
        ok: false,
        error: validationError({
          "window.step": `window.step: ${error.message}`,
        }),
      };
    }
    throw error;
  }
  if (clock.stepCount > MAX_SYNTHETIC_STEPS) {
    return {
      ok: false,
      error: validationError({
        "window.step": `window.step: the window spans ${clock.stepCount} steps; at most ${MAX_SYNTHETIC_STEPS} are supported`,
      }),
    };
  }

  const outcome = await executeScenario(scenario, {
    clock,
    historicalData: syntheticHistory(scenario, assets, clock, market),
    // An explicit empty pool list keeps the resolver off the network.
    defiLlamaPools: [],
  });

  if (!outcome.ok) {
    return { ok: false, error: outcome.error };
  }

  return {
    ok: true,
    run: {
      scenario: outcome.value.scenario,
      market,
      result: outcome.value.result,
    },
  };
}
