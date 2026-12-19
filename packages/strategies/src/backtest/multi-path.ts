import { executeScenario } from "../execute-scenario";
import type {
  ExecuteScenarioOptions,
  ScenarioExecutionError,
  ScenarioExecutionResult,
} from "../execute-scenario";
import { derivePathSeed } from "../rng";
import type { Scenario } from "../scenario";

/**
 * Maximum number of Monte Carlo paths permitted in a single
 * {@link runMultiPathBacktest} call.
 */
export const MAX_PATHS = 1_000;

/**
 * Thrown when `pathCount` passed to {@link runMultiPathBacktest} is not an
 * integer in the range `1..MAX_PATHS`.
 */
export class InvalidPathCountError extends RangeError {
  readonly pathCount: number;
  readonly maxPaths: number;

  constructor(pathCount: number, maxPaths: number = MAX_PATHS) {
    super(
      `Invalid path count: ${pathCount}. Expected an integer between 1 and ${maxPaths}.`
    );
    this.name = "InvalidPathCountError";
    this.pathCount = pathCount;
    this.maxPaths = maxPaths;
    Object.setPrototypeOf(this, InvalidPathCountError.prototype);
  }
}

/** Percentile summary at p5, p25, p50, p75, and p95. */
export interface PercentileSummary {
  readonly p5: number;
  readonly p25: number;
  readonly p50: number;
  readonly p75: number;
  readonly p95: number;
}

/** Result for a single simulated path. */
export interface MultiPathRunResult {
  readonly pathIndex: number;
  readonly seed: bigint;
  readonly execution: ScenarioExecutionResult;
  /** Final strategy equity as a decimal number. */
  readonly finalEquity: number;
  /** Maximum peak-to-trough drawdown fraction (0 or higher). */
  readonly maxDrawdown: number;
  /** True if equity reached zero or below (or liquidation occurred) at any tick. */
  readonly ruined: boolean;
}

/** Aggregated distribution metrics across all simulated paths. */
export interface MultiPathAggregate {
  readonly pathCount: number;
  readonly finalEquity: PercentileSummary;
  readonly maxDrawdown: PercentileSummary;
  /** Fraction of paths that were ruined, in `[0, 1]`. */
  readonly ruinProbability: number;
}

/** Full output returned by {@link runMultiPathBacktest}. */
export interface MultiPathBacktestResult {
  readonly seed: bigint;
  readonly pathCount: number;
  readonly paths: readonly MultiPathRunResult[];
  readonly aggregate: MultiPathAggregate;
}

/** Thrown when an individual path fails inside {@link executeScenario}. */
export class MultiPathExecutionError extends Error {
  readonly pathIndex: number;
  readonly seed: bigint;
  readonly causeError: ScenarioExecutionError;

  constructor(
    pathIndex: number,
    seed: bigint,
    causeError: ScenarioExecutionError
  ) {
    super(
      `Multi-path backtest failed on path ${pathIndex} (seed ${seed}): ${causeError.message}`
    );
    this.name = "MultiPathExecutionError";
    this.pathIndex = pathIndex;
    this.seed = seed;
    this.causeError = causeError;
    Object.setPrototypeOf(this, MultiPathExecutionError.prototype);
  }
}

function validatePathCount(pathCount: number): void {
  if (
    !Number.isInteger(pathCount) ||
    pathCount < 1 ||
    pathCount > MAX_PATHS
  ) {
    throw new InvalidPathCountError(pathCount, MAX_PATHS);
  }
}

function computePercentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const index = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;
  const lowVal = sorted[lower]!;
  const highVal = sorted[upper]!;
  return lowVal + (highVal - lowVal) * weight;
}

function summarizePercentiles(values: readonly number[]): PercentileSummary {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    p5: computePercentile(sorted, 5),
    p25: computePercentile(sorted, 25),
    p50: computePercentile(sorted, 50),
    p75: computePercentile(sorted, 75),
    p95: computePercentile(sorted, 95),
  };
}

function evaluatePathMetrics(execution: ScenarioExecutionResult): {
  finalEquity: number;
  maxDrawdown: number;
  ruined: boolean;
} {
  const { result } = execution;
  const initialCash = Number(result.initialCash.toString());
  const finalEquity = Number(result.strategyEquity.toString());
  const finalValue = Number(result.finalValue.toString());

  let peak = initialCash;
  let maxDrawdown = 0;
  let ruined = initialCash <= 0 || finalEquity <= 0 || finalValue <= 0;

  for (const snapshot of result.snapshots) {
    const equity = Number(snapshot.value.toString());
    if (equity <= 0) {
      ruined = true;
    }
    if (equity > peak) {
      peak = equity;
    }
    if (peak > 0) {
      const drawdown = (peak - equity) / peak;
      if (drawdown > maxDrawdown) {
        maxDrawdown = drawdown;
      }
    }
  }

  if (finalEquity > peak) {
    peak = finalEquity;
  }
  if (peak > 0) {
    const finalDrawdown = (peak - finalEquity) / peak;
    if (finalDrawdown > maxDrawdown) {
      maxDrawdown = finalDrawdown;
    }
  }

  return { finalEquity, maxDrawdown, ruined };
}

/**
 * Runs the same strategy and scenario across `pathCount` deterministic Monte
 * Carlo price paths and aggregates the distribution of outcomes.
 *
 * Each path seed is derived deterministically via {@link derivePathSeed} from
 * the provided `seed` and path index (`0..pathCount - 1`), and executed with
 * {@link executeScenario}.
 *
 * The maximum allowed path count is fixed at {@link MAX_PATHS} (1,000). A
 * `pathCount` of zero, a negative number, a non-integer, or a value greater
 * than {@link MAX_PATHS} throws {@link InvalidPathCountError}.
 *
 * A path is counted as ruined when its equity reaches zero or below (or is
 * liquidated) at any tick.
 */
export async function runMultiPathBacktest(
  scenario: Scenario,
  pathCount: number,
  seed: bigint,
  options: ExecuteScenarioOptions = {}
): Promise<MultiPathBacktestResult> {
  validatePathCount(pathCount);

  const paths: MultiPathRunResult[] = [];
  const finalEquities: number[] = [];
  const maxDrawdowns: number[] = [];
  let ruinedCount = 0;

  for (let pathIndex = 0; pathIndex < pathCount; pathIndex += 1) {
    const pathSeed = derivePathSeed(seed, pathIndex);
    const pathScenario: Scenario = {
      ...scenario,
      seed: pathSeed.toString(),
    };

    const outcome = await executeScenario(pathScenario, options);
    if (!outcome.ok) {
      throw new MultiPathExecutionError(pathIndex, pathSeed, outcome.error);
    }

    const { finalEquity, maxDrawdown, ruined } = evaluatePathMetrics(
      outcome.value
    );
    if (ruined) {
      ruinedCount += 1;
    }

    finalEquities.push(finalEquity);
    maxDrawdowns.push(maxDrawdown);
    paths.push({
      pathIndex,
      seed: pathSeed,
      execution: outcome.value,
      finalEquity,
      maxDrawdown,
      ruined,
    });
  }

  return {
    seed,
    pathCount,
    paths,
    aggregate: {
      pathCount,
      finalEquity: summarizePercentiles(finalEquities),
      maxDrawdown: summarizePercentiles(maxDrawdowns),
      ruinProbability: ruinedCount / pathCount,
    },
  };
}
