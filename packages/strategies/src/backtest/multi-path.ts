import { executeScenario } from "../execute-scenario";
import type {
  ExecuteScenarioOptions,
  ScenarioExecutionError,
  ScenarioExecutionResult,
} from "../execute-scenario";
import { derivePathSeed } from "../rng";
import type { Scenario } from "../scenario";
import { FixedPointDecimal } from "../types";

const ZERO = FixedPointDecimal.fromStroops(0n);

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
  readonly p5: FixedPointDecimal;
  readonly p25: FixedPointDecimal;
  readonly p50: FixedPointDecimal;
  readonly p75: FixedPointDecimal;
  readonly p95: FixedPointDecimal;
}

/** Result for a single simulated path. */
export interface MultiPathRunResult {
  readonly pathIndex: number;
  readonly seed: bigint;
  readonly execution: ScenarioExecutionResult;
  /** Final strategy equity. */
  readonly finalEquity: FixedPointDecimal;
  /** Maximum peak-to-trough drawdown fraction (0 or higher). */
  readonly maxDrawdown: FixedPointDecimal;
  /**
   * True if strategy equity, portfolio value, or any snapshot value is zero
   * or below, or if starting cash is not positive.
   */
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

/**
 * Linear-interpolated percentile over sorted fixed-point values. The rank
 * `p * (n - 1) / 100` is kept as an integer numerator, so the interpolation
 * weight is exact and only the final stroop-level division truncates.
 */
function computePercentile(
  sorted: readonly FixedPointDecimal[],
  p: number
): FixedPointDecimal {
  if (sorted.length === 0) return ZERO;
  const scaledRank = BigInt(p) * BigInt(sorted.length - 1);
  const lower = Number(scaledRank / 100n);
  const remainder = scaledRank % 100n;
  const lowVal = sorted[lower]!;
  if (remainder === 0n) return lowVal;
  const highVal = sorted[lower + 1]!;
  const lowStroops = lowVal.toStroops();
  const offset = ((highVal.toStroops() - lowStroops) * remainder) / 100n;
  return FixedPointDecimal.fromStroops(lowStroops + offset);
}

function summarizePercentiles(
  values: readonly FixedPointDecimal[]
): PercentileSummary {
  const sorted = [...values].sort((a, b) => a.compareTo(b));
  return {
    p5: computePercentile(sorted, 5),
    p25: computePercentile(sorted, 25),
    p50: computePercentile(sorted, 50),
    p75: computePercentile(sorted, 75),
    p95: computePercentile(sorted, 95),
  };
}

function evaluatePathMetrics(execution: ScenarioExecutionResult): {
  finalEquity: FixedPointDecimal;
  maxDrawdown: FixedPointDecimal;
  ruined: boolean;
} {
  const { result } = execution;
  const finalEquity = result.strategyEquity;

  let peak = result.initialCash;
  let maxDrawdown = ZERO;
  let ruined =
    result.initialCash.compareTo(ZERO) <= 0 ||
    finalEquity.compareTo(ZERO) <= 0 ||
    result.finalValue.compareTo(ZERO) <= 0;

  for (const snapshot of result.snapshots) {
    const equity = snapshot.value;
    if (equity.compareTo(ZERO) <= 0) {
      ruined = true;
    }
    if (equity.compareTo(peak) > 0) {
      peak = equity;
    }
    if (peak.compareTo(ZERO) > 0) {
      const drawdown = peak.sub(equity).div(peak);
      if (drawdown.compareTo(maxDrawdown) > 0) {
        maxDrawdown = drawdown;
      }
    }
  }

  if (finalEquity.compareTo(peak) > 0) {
    peak = finalEquity;
  }
  if (peak.compareTo(ZERO) > 0) {
    const finalDrawdown = peak.sub(finalEquity).div(peak);
    if (finalDrawdown.compareTo(maxDrawdown) > 0) {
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
 * A path is counted as ruined when any snapshot value, the final strategy
 * equity, or the final portfolio value is zero or below, or when the starting
 * cash is not positive. Liquidations are not tracked separately.
 */
export async function runMultiPathBacktest(
  scenario: Scenario,
  pathCount: number,
  seed: bigint,
  options: ExecuteScenarioOptions = {}
): Promise<MultiPathBacktestResult> {
  validatePathCount(pathCount);

  const paths: MultiPathRunResult[] = [];
  const finalEquities: FixedPointDecimal[] = [];
  const maxDrawdowns: FixedPointDecimal[] = [];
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
