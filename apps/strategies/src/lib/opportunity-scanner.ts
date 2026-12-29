import {
  BUY_AND_HOLD_ID,
  Decimal,
  DELTA_NEUTRAL_ID,
  DEFAULT_REGIME_ASSET,
  FixedPointDecimal,
  MARKET_REGIMES,
  STRATEGY_DEFINITIONS,
  buildRegimeScenario,
  resolveStrategy,
  runBacktest,
  scenarioClock,
  scenarioFundingRate,
  scenarioPriceFeed,
} from "@meridian/strategies";
import type { MarketRegime, Scenario } from "@meridian/strategies";
import { SERIES_SCALE, summarizeRiskMetrics } from "./risk-series";
import type { MetricResult } from "./risk-series";

export const DEFAULT_OPPORTUNITY_SCANNER_SEED =
  "meridian-opportunity-scanner-v1";
type StrategyParamBuilder = (
  scenario: Scenario
) => Readonly<Record<string, string>>;

interface ScannerStrategy {
  readonly id: string;
  readonly version: string;
  readonly buildParams: StrategyParamBuilder;
}

function singleStrategyParams(
  scenario: Scenario
): Readonly<Record<string, string>> {
  if (scenario.strategy === undefined) {
    throw new Error("The opportunity scanner needs a single-strategy scenario");
  }
  return scenario.strategy.params;
}

const PARAM_BUILDERS: Readonly<Record<string, StrategyParamBuilder>> = {
  [BUY_AND_HOLD_ID]: (scenario) => ({
    asset: scenario.assets[0] ?? "",
  }),
  [DELTA_NEUTRAL_ID]: singleStrategyParams,
};

const SUPPORTED_STRATEGIES: readonly ScannerStrategy[] =
  STRATEGY_DEFINITIONS.flatMap((definition) => {
    const buildParams = PARAM_BUILDERS[definition.id];
    return buildParams
      ? [{ id: definition.id, version: definition.version, buildParams }]
      : [];
  });

export const SUPPORTED_SCANNER_STRATEGY_IDS = SUPPORTED_STRATEGIES.map(
  (strategy) => strategy.id
);

export interface OpportunityRunSpec {
  readonly regime: MarketRegime;
  readonly strategyId: string;
  readonly strategyVersion: string;
  readonly seed: string;
}

export type OpportunityScore =
  | { readonly kind: "finite"; readonly value: Decimal }
  | { readonly kind: "positive-infinity" }
  | { readonly kind: "negative-infinity" };

export interface OpportunityCell {
  readonly regime: MarketRegime;
  readonly strategyId: string;
  readonly seed: string;
  readonly runLengthSteps: number;
  readonly score: OpportunityScore;
  readonly finalValue: Decimal;
  readonly pnl: Decimal;
  /** Fractional return, e.g. 0.1 means 10%. */
  readonly returnRate: Decimal;
  readonly maxDrawdown: MetricResult;
  readonly annualizedSharpe: MetricResult;
  readonly valueAtRisk: MetricResult;
  readonly fees: Decimal;
}

export interface OpportunityFilters {
  readonly regime: MarketRegime | "all";
  readonly strategyId: string | "all";
  readonly minimumRunLength: number;
}

export function buildOpportunityMatrix(
  seed: string = DEFAULT_OPPORTUNITY_SCANNER_SEED
): OpportunityRunSpec[] {
  if (seed.length === 0) {
    throw new RangeError("Scanner seed must not be empty");
  }
  return MARKET_REGIMES.flatMap((regime) =>
    SUPPORTED_STRATEGIES.map((strategy) => ({
      regime,
      strategyId: strategy.id,
      strategyVersion: strategy.version,
      seed: `${seed}:${regime}`,
    }))
  );
}

function decimalFromStroops(value: { toStroops(): bigint }): Decimal {
  return Decimal.fromStroops(value.toStroops()).rescale(SERIES_SCALE);
}

function opportunityScore(
  returnRate: Decimal,
  maxDrawdown: Decimal
): OpportunityScore {
  if (maxDrawdown.isZero()) {
    if (returnRate.gt(Decimal.zero(returnRate.scale))) {
      return { kind: "positive-infinity" };
    }
    if (returnRate.lt(Decimal.zero(returnRate.scale))) {
      return { kind: "negative-infinity" };
    }
    return { kind: "finite", value: Decimal.zero(SERIES_SCALE) };
  }
  return { kind: "finite", value: returnRate.div(maxDrawdown) };
}

function strategyFor(id: string): ScannerStrategy {
  const strategy = SUPPORTED_STRATEGIES.find((item) => item.id === id);
  if (strategy === undefined) {
    throw new Error(`No scanner configuration exists for strategy "${id}"`);
  }
  return strategy;
}

function executeOpportunitySpec(
  spec: OpportunityRunSpec,
  scenario: Scenario,
  regimeScenario: Scenario
) {
  const prices = scenarioPriceFeed(regimeScenario);
  const common = {
    clock: scenarioClock(regimeScenario),
    assets: [DEFAULT_REGIME_ASSET],
    prices,
    initialCash: FixedPointDecimal.fromString(scenario.startingCapital),
  };

  if (spec.strategyId === BUY_AND_HOLD_ID) {
    const resolved = resolveStrategy(
      BUY_AND_HOLD_ID,
      spec.strategyVersion,
      singleStrategyParams(scenario),
      { priceFeed: prices }
    );
    return runBacktest({
      ...common,
      strategy: resolved.strategy,
      strategyConfig: resolved.config,
    });
  }
  if (spec.strategyId === DELTA_NEUTRAL_ID) {
    const resolved = resolveStrategy(
      DELTA_NEUTRAL_ID,
      spec.strategyVersion,
      singleStrategyParams(scenario),
      { priceFeed: prices }
    );
    return runBacktest({
      ...common,
      strategy: resolved.strategy,
      strategyConfig: resolved.config,
      accrual: { fundingRate: scenarioFundingRate(regimeScenario) },
    });
  }
  throw new Error(`No runner exists for strategy "${spec.strategyId}"`);
}

export async function runOpportunityScan(
  seed: string = DEFAULT_OPPORTUNITY_SCANNER_SEED
): Promise<OpportunityCell[]> {
  const matrix = buildOpportunityMatrix(seed);
  const cells: OpportunityCell[] = [];

  for (const spec of matrix) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const regimeScenario = buildRegimeScenario(spec.regime, {
      seed: spec.seed,
    });
    const strategy = strategyFor(spec.strategyId);
    const scenario: Scenario = {
      ...regimeScenario,
      strategy: {
        id: strategy.id,
        version: strategy.version,
        params: strategy.buildParams(regimeScenario),
      },
    };
    const result = executeOpportunitySpec(spec, scenario, regimeScenario);
    const risk = summarizeRiskMetrics({
      snapshots: result.snapshots,
      step: scenario.window.step,
    });
    if (risk.kind !== "computed") {
      throw new Error(
        `${spec.strategyId} in ${spec.regime} risk metrics are invalid: ${risk.reason}`
      );
    }
    if (risk.maxDrawdown.status !== "ok") {
      throw new Error(
        `${spec.strategyId} in ${spec.regime} has no maximum drawdown`
      );
    }

    const initialValue = decimalFromStroops(result.initialCash);
    const finalValue = decimalFromStroops(result.finalValue);
    const pnl = finalValue.sub(initialValue);
    const returnRate = pnl.div(initialValue);
    cells.push({
      regime: spec.regime,
      strategyId: spec.strategyId,
      seed: spec.seed,
      runLengthSteps: result.snapshots.length - 1,
      score: opportunityScore(returnRate, risk.maxDrawdown.value),
      finalValue,
      pnl,
      returnRate,
      maxDrawdown: risk.maxDrawdown,
      annualizedSharpe: risk.annualizedSharpe,
      valueAtRisk: risk.valueAtRisk,
      fees: decimalFromStroops(result.totalFees),
    });
  }

  return rankOpportunityCells(cells);
}

function compareDecimal(left: Decimal, right: Decimal): number {
  if (left.gt(right)) return 1;
  if (left.lt(right)) return -1;
  return 0;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareScore(left: OpportunityScore, right: OpportunityScore): number {
  const rank = {
    "negative-infinity": 0,
    finite: 1,
    "positive-infinity": 2,
  } as const;
  const rankDifference = rank[left.kind] - rank[right.kind];
  if (rankDifference !== 0) return rankDifference;
  if (left.kind === "finite" && right.kind === "finite") {
    return compareDecimal(left.value, right.value);
  }
  return 0;
}

export function rankOpportunityCells(
  cells: readonly OpportunityCell[]
): OpportunityCell[] {
  return [...cells].sort((left, right) => {
    const scoreOrder = compareScore(right.score, left.score);
    if (scoreOrder !== 0) return scoreOrder;

    const valueOrder = compareDecimal(right.finalValue, left.finalValue);
    if (valueOrder !== 0) return valueOrder;

    const strategyOrder = compareText(left.strategyId, right.strategyId);
    if (strategyOrder !== 0) return strategyOrder;

    return compareText(left.regime, right.regime);
  });
}

export function filterOpportunityCells(
  cells: readonly OpportunityCell[],
  filters: OpportunityFilters
): OpportunityCell[] {
  if (
    !Number.isSafeInteger(filters.minimumRunLength) ||
    filters.minimumRunLength < 1
  ) {
    throw new RangeError("Minimum run length must be a positive whole number");
  }
  return cells.filter(
    (cell) =>
      (filters.regime === "all" || cell.regime === filters.regime) &&
      (filters.strategyId === "all" ||
        cell.strategyId === filters.strategyId) &&
      cell.runLengthSteps >= filters.minimumRunLength
  );
}

export function formatOpportunityScore(score: OpportunityScore): string {
  if (score.kind === "positive-infinity") return "+∞";
  if (score.kind === "negative-infinity") return "−∞";
  return score.value.toFixed(2);
}
