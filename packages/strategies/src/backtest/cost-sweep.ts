import { ZERO_COSTS } from "../costs";
import { Decimal } from "../decimal";
import { executeScenario } from "../execute-scenario";
import type { ExecuteScenarioOptions } from "../execute-scenario";
import { computeReportRiskMetrics } from "../report-builder";
import { scenarioCostSchedule } from "../scenario";
import type { Scenario } from "../scenario";
import { FixedBpsSlippageModel, ZERO_SLIPPAGE_MODEL } from "../slippage-model";
import { FixedPointDecimal } from "../types";
import type { BacktestResult } from "./runner";

/** Maximum number of (swapFeeRate, slippageBps) grid points allowed in a sweep. */
export const MAX_SWEEP_POINTS = 400;

const METRICS_SCALE = 18;
const ZERO_FIXED = FixedPointDecimal.fromStroops(0n);

/**
 * Thrown when a cost sweep grid is empty, contains negative or duplicate
 * values, or exceeds {@link MAX_SWEEP_POINTS}.
 */
export class InvalidSweepGridError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidSweepGridError";
    Object.setPrototypeOf(this, InvalidSweepGridError.prototype);
  }
}

/** Metrics summary for the zero-cost, zero-slippage baseline run. */
export interface CostSweepBaseline {
  readonly finalValue: FixedPointDecimal;
  readonly totalReturn: FixedPointDecimal;
  readonly maxDrawdown: FixedPointDecimal;
}

/** Metrics summary for a single (swapFeeRate, slippageBps) grid point. */
export interface CostSweepPoint extends CostSweepBaseline {
  readonly swapFeeRate: FixedPointDecimal;
  readonly slippageBps: bigint;
}

/**
 * Lowest fee rate in the grid at which total return is zero or negative for a
 * given slippage setting, or `null` when no grid point reaches break-even.
 */
export interface CostSweepBreakEven {
  readonly slippageBps: bigint;
  readonly breakEvenFeeRate: FixedPointDecimal | null;
}

/** Full output of {@link runCostSweep}. */
export interface CostSweepResult {
  readonly baseline: CostSweepBaseline;
  readonly points: readonly CostSweepPoint[];
  readonly breakEvenBySlippage: readonly CostSweepBreakEven[];
}

function validateSweepGrid(
  swapFeeRates: readonly FixedPointDecimal[],
  slippageBps: readonly bigint[]
): void {
  if (swapFeeRates.length === 0) {
    throw new InvalidSweepGridError("swapFeeRates must not be empty");
  }
  if (slippageBps.length === 0) {
    throw new InvalidSweepGridError("slippageBps must not be empty");
  }

  const seenFees = new Set<bigint>();
  for (const rate of swapFeeRates) {
    const stroops = rate.toStroops();
    if (stroops < 0n) {
      throw new InvalidSweepGridError(
        `swapFeeRates cannot contain negative value: ${rate.toString()}`
      );
    }
    if (seenFees.has(stroops)) {
      throw new InvalidSweepGridError(
        `swapFeeRates contains duplicate value: ${rate.toString()}`
      );
    }
    seenFees.add(stroops);
  }

  const seenSlippage = new Set<bigint>();
  for (const bps of slippageBps) {
    if (bps < 0n) {
      throw new InvalidSweepGridError(
        `slippageBps cannot contain negative value: ${bps.toString()}`
      );
    }
    if (seenSlippage.has(bps)) {
      throw new InvalidSweepGridError(
        `slippageBps contains duplicate value: ${bps.toString()}`
      );
    }
    seenSlippage.add(bps);
  }

  const totalPoints = swapFeeRates.length * slippageBps.length;
  if (totalPoints > MAX_SWEEP_POINTS) {
    throw new InvalidSweepGridError(
      `Sweep grid has ${totalPoints} points, exceeding the maximum of ${MAX_SWEEP_POINTS}`
    );
  }
}

function computeTotalReturn(
  initialCash: FixedPointDecimal,
  finalValue: FixedPointDecimal
): FixedPointDecimal {
  const initial = new Decimal(initialCash.toStroops(), 7).rescale(
    METRICS_SCALE
  );
  if (!initial.isPositive()) {
    return ZERO_FIXED;
  }
  const final = new Decimal(finalValue.toStroops(), 7).rescale(METRICS_SCALE);
  const ret = final.sub(initial).div(initial);
  return FixedPointDecimal.fromStroops(ret.toStroops());
}

function extractMetrics(result: BacktestResult): CostSweepBaseline {
  const riskMetrics = computeReportRiskMetrics(result.snapshots);
  return {
    finalValue: result.finalValue,
    totalReturn: computeTotalReturn(result.initialCash, result.finalValue),
    maxDrawdown: riskMetrics.maxDrawdown,
  };
}

/**
 * Runs one scenario across a grid of swap fee rates and slippage settings.
 *
 * Executes a zero-cost, zero-slippage baseline first, then runs every
 * `(swapFeeRate, slippageBps)` pair with `swapFeeRates` outer and `slippageBps`
 * inner. Each grid run preserves the scenario's own `networkFee`.
 */
export async function runCostSweep(
  scenario: Scenario | unknown,
  swapFeeRates: readonly FixedPointDecimal[],
  slippageBps: readonly bigint[],
  options: ExecuteScenarioOptions = {}
): Promise<CostSweepResult> {
  validateSweepGrid(swapFeeRates, slippageBps);

  const baselineOutcome = await executeScenario(scenario, {
    ...options,
    execution: {
      costSchedule: ZERO_COSTS,
      slippageModel: ZERO_SLIPPAGE_MODEL,
    },
  });

  if (!baselineOutcome.ok) {
    throw new Error(
      `Cost sweep baseline execution failed (${baselineOutcome.error.kind}): ${baselineOutcome.error.message}`
    );
  }

  const validatedScenario = baselineOutcome.value.scenario;
  const networkFee = scenarioCostSchedule(validatedScenario).networkFee;
  const baseline = extractMetrics(baselineOutcome.value.result);

  const points: CostSweepPoint[] = [];

  for (const swapFeeRate of swapFeeRates) {
    for (const bps of slippageBps) {
      const outcome = await executeScenario(validatedScenario, {
        ...options,
        execution: {
          costSchedule: {
            swapFeeRate,
            networkFee,
          },
          slippageModel: new FixedBpsSlippageModel(bps),
        },
      });

      if (!outcome.ok) {
        throw new Error(
          `Cost sweep point (fee=${swapFeeRate.toString()}, slippageBps=${bps.toString()}) failed (${outcome.error.kind}): ${outcome.error.message}`
        );
      }

      const metrics = extractMetrics(outcome.value.result);
      points.push({
        swapFeeRate,
        slippageBps: bps,
        ...metrics,
      });
    }
  }

  const breakEvenBySlippage: CostSweepBreakEven[] = slippageBps.map((bps) => {
    let lowestFee: FixedPointDecimal | null = null;
    for (const point of points) {
      if (point.slippageBps !== bps) {
        continue;
      }
      if (point.totalReturn.toStroops() <= 0n) {
        if (
          lowestFee === null ||
          point.swapFeeRate.toStroops() < lowestFee.toStroops()
        ) {
          lowestFee = point.swapFeeRate;
        }
      }
    }
    return {
      slippageBps: bps,
      breakEvenFeeRate: lowestFee,
    };
  });

  return {
    baseline,
    points,
    breakEvenBySlippage,
  };
}
