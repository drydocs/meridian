import { SimulationClock } from "../clock";
import { Decimal } from "../decimal";
import { maxDrawdown } from "../risk-metrics";
import {
  durationToMilliseconds,
  scenarioCostSchedule,
  toIsoInstant,
} from "../scenario";
import type { Scenario } from "../scenario";
import type { EngineOrder, Strategy } from "../strategy";
import { FixedPointDecimal } from "../types";
import type { AssetSymbol, PriceFeed, SimulationTimestamp } from "../types";
import { runBacktest } from "./runner";
import type { AccrualConfig, BacktestResult, ExecutionConfig } from "./runner";

export type StrategyParams = Readonly<Record<string, string>>;

export type ParameterSelector<TParams = StrategyParams> = (
  inSample: Scenario
) => TParams;

export type WalkForwardErrorCode =
  | "INVALID_DURATION"
  | "UNALIGNED_DURATION"
  | "WINDOW_TOO_SHORT"
  | "INVALID_SCENARIO";

/**
 * Typed error thrown when walk-forward fold settings or scenario window
 * boundaries are invalid.
 */
export class WalkForwardConfigError extends Error {
  readonly code: WalkForwardErrorCode;

  constructor(code: WalkForwardErrorCode, message: string) {
    super(message);
    this.name = "WalkForwardConfigError";
    this.code = code;
  }
}

export interface WalkForwardWindow {
  readonly start: string;
  readonly end: string;
  readonly startMs: SimulationTimestamp;
  readonly endMs: SimulationTimestamp;
}

export interface WalkForwardFold<TParams = StrategyParams> {
  readonly index: number;
  readonly trainWindow: WalkForwardWindow;
  readonly testWindow: WalkForwardWindow;
  readonly selectedParams: TParams;
  readonly inSample: BacktestResult;
  readonly outOfSample: BacktestResult;
  readonly outOfSampleEquityChange: FixedPointDecimal;
  readonly outOfSampleMaxDrawdown: Decimal;
}

export interface WalkForwardAggregateMetrics {
  readonly foldCount: number;
  readonly meanFinalEquityChange: FixedPointDecimal;
  readonly worstFinalEquityChange: FixedPointDecimal;
  readonly worstMaxDrawdown: Decimal;
}

export interface WalkForwardResult<TParams = StrategyParams> {
  readonly folds: readonly WalkForwardFold<TParams>[];
  readonly aggregate: WalkForwardAggregateMetrics;
}

export interface WalkForwardConfig<
  TParams = StrategyParams,
  TConfig = TParams,
  TOrder extends EngineOrder = EngineOrder,
> {
  readonly scenario: Scenario;
  /** In-sample training duration, as an ISO-8601 duration string or positive milliseconds. */
  readonly trainDuration: string | number;
  /** Out-of-sample test duration, as an ISO-8601 duration string or positive milliseconds. */
  readonly testDuration: string | number;
  /** Selects strategy parameters from each fold's in-sample scenario segment. */
  readonly selectParams: ParameterSelector<TParams>;
  readonly prices: PriceFeed;
  /**
   * Strategy instance or factory. Passing a factory ensures a fresh strategy
   * instance is created for each fold segment.
   */
  readonly strategy:
    | Strategy<TConfig, TOrder>
    | ((params: TParams, segment: Scenario) => Strategy<TConfig, TOrder>);
  /**
   * Optional mapper from selected parameters to the strategy's config type.
   * Defaults to passing `params` directly as `strategyConfig`.
   */
  readonly mapParams?: (params: TParams, segment: Scenario) => TConfig;
  /** Execution configuration; defaults to the scenario's own cost schedule. */
  readonly execution?: ExecutionConfig;
  readonly accrual?: AccrualConfig;
}

const DRAWDOWN_SCALE = 18;

/**
 * Splits a scenario window into rolling train/test folds, selects parameters on
 * each in-sample segment, and evaluates them on the immediately following
 * held-out out-of-sample segment.
 *
 * Fold `i` trains on `[start + i * testDuration, start + i * testDuration + trainDuration]`
 * and tests on `[trainEnd, trainEnd + testDuration]`. Any trailing segment
 * shorter than `testDuration` is dropped.
 */
export function runWalkForward<
  TParams = StrategyParams,
  TConfig = TParams,
  TOrder extends EngineOrder = EngineOrder,
>(
  config: WalkForwardConfig<TParams, TConfig, TOrder>
): WalkForwardResult<TParams> {
  const { scenario, prices, selectParams } = config;

  const windowStartMs = Date.parse(scenario.window.start);
  const windowEndMs = Date.parse(scenario.window.end);
  if (
    !Number.isSafeInteger(windowStartMs) ||
    !Number.isSafeInteger(windowEndMs) ||
    windowEndMs <= windowStartMs
  ) {
    throw new WalkForwardConfigError(
      "INVALID_SCENARIO",
      `Scenario window must have valid start < end, got ${scenario.window.start}..${scenario.window.end}`
    );
  }

  let stepMs: number;
  try {
    stepMs = durationToMilliseconds(scenario.window.step);
  } catch (error) {
    throw new WalkForwardConfigError(
      "INVALID_SCENARIO",
      error instanceof Error ? error.message : String(error)
    );
  }
  if (!Number.isSafeInteger(stepMs) || stepMs <= 0) {
    throw new WalkForwardConfigError(
      "INVALID_SCENARIO",
      `Scenario window step must be a positive duration, got ${scenario.window.step}`
    );
  }

  const trainMs = parseDurationMs(config.trainDuration, "trainDuration");
  const testMs = parseDurationMs(config.testDuration, "testDuration");

  if (trainMs % stepMs !== 0) {
    throw new WalkForwardConfigError(
      "UNALIGNED_DURATION",
      `trainDuration (${trainMs} ms) must be an exact multiple of scenario step (${stepMs} ms)`
    );
  }
  if (testMs % stepMs !== 0) {
    throw new WalkForwardConfigError(
      "UNALIGNED_DURATION",
      `testDuration (${testMs} ms) must be an exact multiple of scenario step (${stepMs} ms)`
    );
  }

  const totalWindowMs = windowEndMs - windowStartMs;
  if (trainMs + testMs > totalWindowMs) {
    throw new WalkForwardConfigError(
      "WINDOW_TOO_SHORT",
      `Scenario window (${totalWindowMs} ms) is shorter than trainDuration + testDuration (${trainMs + testMs} ms)`
    );
  }

  const initialCash = FixedPointDecimal.fromString(scenario.startingCapital);
  const assets = scenario.assets as readonly AssetSymbol[];
  const execution: ExecutionConfig = config.execution ?? {
    costSchedule: scenarioCostSchedule(scenario),
  };

  const folds: WalkForwardFold<TParams>[] = [];
  let foldIndex = 0;

  for (
    let trainStartMs = windowStartMs;
    trainStartMs + trainMs + testMs <= windowEndMs;
    trainStartMs += testMs
  ) {
    const trainEndMs = trainStartMs + trainMs;
    const testStartMs = trainEndMs;
    const testEndMs = testStartMs + testMs;

    const trainWindow: WalkForwardWindow = {
      start: toIsoInstant(trainStartMs),
      end: toIsoInstant(trainEndMs),
      startMs: trainStartMs,
      endMs: trainEndMs,
    };
    const testWindow: WalkForwardWindow = {
      start: toIsoInstant(testStartMs),
      end: toIsoInstant(testEndMs),
      startMs: testStartMs,
      endMs: testEndMs,
    };

    const inSampleScenario = sliceScenario(scenario, trainWindow);
    const selectedParams = selectParams(inSampleScenario);

    const outOfSampleScenario = sliceScenario(scenario, testWindow);

    const inSample = runSegment({
      segment: inSampleScenario,
      window: trainWindow,
      stepMs,
      assets,
      prices,
      initialCash,
      selectedParams,
      strategy: config.strategy,
      mapParams: config.mapParams,
      execution,
      accrual: config.accrual,
    });

    const outOfSample = runSegment({
      segment: outOfSampleScenario,
      window: testWindow,
      stepMs,
      assets,
      prices,
      initialCash,
      selectedParams,
      strategy: config.strategy,
      mapParams: config.mapParams,
      execution,
      accrual: config.accrual,
    });

    const outOfSampleEquityChange = outOfSample.strategyEquity.sub(
      outOfSample.initialCash
    );
    const outOfSampleMaxDrawdown = computeBacktestMaxDrawdown(outOfSample);

    folds.push({
      index: foldIndex,
      trainWindow,
      testWindow,
      selectedParams,
      inSample,
      outOfSample,
      outOfSampleEquityChange,
      outOfSampleMaxDrawdown,
    });

    foldIndex += 1;
  }

  return {
    folds,
    aggregate: computeAggregateMetrics(folds),
  };
}

function parseDurationMs(value: string | number, name: string): number {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new WalkForwardConfigError(
        "INVALID_DURATION",
        `${name} must be a positive safe integer in milliseconds, got ${value}`
      );
    }
    return value;
  }

  if (typeof value !== "string" || value.length === 0) {
    throw new WalkForwardConfigError(
      "INVALID_DURATION",
      `${name} must be a positive ISO-8601 duration string or positive milliseconds`
    );
  }

  let ms: number;
  try {
    ms = durationToMilliseconds(value);
  } catch (error) {
    throw new WalkForwardConfigError(
      "INVALID_DURATION",
      `${name}: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  if (!Number.isSafeInteger(ms) || ms <= 0) {
    throw new WalkForwardConfigError(
      "INVALID_DURATION",
      `${name} must be a positive duration, got ${value}`
    );
  }

  return ms;
}

function sliceScenario(
  scenario: Scenario,
  window: WalkForwardWindow
): Scenario {
  return {
    ...scenario,
    window: {
      start: window.start,
      end: window.end,
      step: scenario.window.step,
    },
  };
}

function runSegment<TParams, TConfig, TOrder extends EngineOrder>(args: {
  readonly segment: Scenario;
  readonly window: WalkForwardWindow;
  readonly stepMs: number;
  readonly assets: readonly AssetSymbol[];
  readonly prices: PriceFeed;
  readonly initialCash: FixedPointDecimal;
  readonly selectedParams: TParams;
  readonly strategy:
    | Strategy<TConfig, TOrder>
    | ((params: TParams, segment: Scenario) => Strategy<TConfig, TOrder>);
  readonly mapParams:
    ((params: TParams, segment: Scenario) => TConfig) | undefined;
  readonly execution: ExecutionConfig;
  readonly accrual: AccrualConfig | undefined;
}): BacktestResult {
  const clock = new SimulationClock({
    start: args.window.startMs,
    end: args.window.endMs,
    stepMs: args.stepMs,
  });

  const strategyInstance =
    typeof args.strategy === "function"
      ? args.strategy(args.selectedParams, args.segment)
      : args.strategy;

  const strategyConfig = args.mapParams
    ? args.mapParams(args.selectedParams, args.segment)
    : (args.selectedParams as unknown as TConfig);

  return runBacktest({
    clock,
    assets: args.assets,
    prices: args.prices,
    strategy: strategyInstance,
    strategyConfig,
    initialCash: args.initialCash,
    execution: args.execution,
    ...(args.accrual ? { accrual: args.accrual } : {}),
  });
}

function computeBacktestMaxDrawdown(result: BacktestResult): Decimal {
  if (result.snapshots.length === 0) {
    return Decimal.zero(DRAWDOWN_SCALE);
  }

  const drawdowns: Decimal[] = [];
  let peak = Decimal.fromString(
    result.snapshots[0]!.value.toString(),
    DRAWDOWN_SCALE
  );

  for (const snapshot of result.snapshots) {
    const value = Decimal.fromString(snapshot.value.toString(), DRAWDOWN_SCALE);
    if (value.gt(peak)) {
      peak = value;
    }
    if (peak.isPositive()) {
      drawdowns.push(value.div(peak).sub(Decimal.one(DRAWDOWN_SCALE)));
    } else {
      drawdowns.push(Decimal.zero(DRAWDOWN_SCALE));
    }
  }

  return maxDrawdown(drawdowns);
}

function computeAggregateMetrics<TParams>(
  folds: readonly WalkForwardFold<TParams>[]
): WalkForwardAggregateMetrics {
  let equityChangeSumStroops = 0n;
  let worstEquityChange = folds[0]!.outOfSampleEquityChange;
  let worstMaxDrawdown = folds[0]!.outOfSampleMaxDrawdown;

  for (const fold of folds) {
    equityChangeSumStroops += fold.outOfSampleEquityChange.toStroops();

    if (
      fold.outOfSampleEquityChange.toStroops() < worstEquityChange.toStroops()
    ) {
      worstEquityChange = fold.outOfSampleEquityChange;
    }
    if (fold.outOfSampleMaxDrawdown.gt(worstMaxDrawdown)) {
      worstMaxDrawdown = fold.outOfSampleMaxDrawdown;
    }
  }

  const meanFinalEquityChange = FixedPointDecimal.fromStroops(
    equityChangeSumStroops / BigInt(folds.length)
  );

  return {
    foldCount: folds.length,
    meanFinalEquityChange,
    worstFinalEquityChange: worstEquityChange,
    worstMaxDrawdown,
  };
}
