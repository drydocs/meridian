import { describe, expect, it } from "vitest";
import { buildRegimeScenario } from "../regime-scenarios";
import { derivePathSeed } from "../rng";
import { FixedPointDecimal } from "../types";
import {
  InvalidPathCountError,
  MAX_PATHS,
  MultiPathExecutionError,
  runMultiPathBacktest,
} from "./multi-path";
import type { PercentileSummary } from "./multi-path";

const ZERO = FixedPointDecimal.fromStroops(0n);

function describePercentiles(summary: PercentileSummary): string[] {
  return [summary.p5, summary.p25, summary.p50, summary.p75, summary.p95].map(
    (value) => value.toString()
  );
}

function maxDrawdownOfSeries(
  values: readonly FixedPointDecimal[]
): FixedPointDecimal {
  let peak = values[0]!;
  let maxDrawdown = ZERO;
  for (const value of values) {
    if (value.compareTo(peak) > 0) {
      peak = value;
    }
    if (peak.compareTo(ZERO) > 0) {
      const drawdown = peak.sub(value).div(peak);
      if (drawdown.compareTo(maxDrawdown) > 0) {
        maxDrawdown = drawdown;
      }
    }
  }
  return maxDrawdown;
}

const marketBase = {
  startMs: Date.UTC(2024, 0, 1),
  stepMs: 3_600_000,
  capital: "10000",
  seed: "base-seed",
};

function createTestScenario() {
  return buildRegimeScenario("trending", {
    startMs: Date.UTC(2024, 0, 1),
    steps: 6,
    stepMs: 3_600_000,
    capital: "10000",
    seed: "base-seed",
  });
}

describe("runMultiPathBacktest", () => {
  it("produces deterministic results and a stable aggregate for a fixed seed", async () => {
    const scenario = createTestScenario();
    const seed = 42n;
    const pathCount = 5;

    const first = await runMultiPathBacktest(scenario, pathCount, seed);
    const second = await runMultiPathBacktest(scenario, pathCount, seed);

    expect(first.seed).toBe(seed);
    expect(first.pathCount).toBe(pathCount);
    expect(first.paths).toHaveLength(pathCount);

    for (let i = 0; i < pathCount; i += 1) {
      expect(first.paths[i]!.pathIndex).toBe(i);
      expect(first.paths[i]!.seed).toBe(derivePathSeed(seed, i));
      expect(first.paths[i]!.finalEquity.toString()).toBe(
        second.paths[i]!.finalEquity.toString()
      );
      expect(first.paths[i]!.maxDrawdown.toString()).toBe(
        second.paths[i]!.maxDrawdown.toString()
      );
      expect(first.paths[i]!.ruined).toBe(second.paths[i]!.ruined);
    }

    expect(describePercentiles(first.aggregate.finalEquity)).toEqual(
      describePercentiles(second.aggregate.finalEquity)
    );
    expect(describePercentiles(first.aggregate.maxDrawdown)).toEqual(
      describePercentiles(second.aggregate.maxDrawdown)
    );
    expect(first.aggregate.pathCount).toBe(pathCount);

    const { finalEquity, maxDrawdown, ruinProbability } = first.aggregate;
    const ordered = (values: PercentileSummary) => [
      values.p5,
      values.p25,
      values.p50,
      values.p75,
      values.p95,
    ];
    for (const values of [ordered(finalEquity), ordered(maxDrawdown)]) {
      for (let i = 1; i < values.length; i += 1) {
        expect(values[i - 1]!.compareTo(values[i]!)).toBeLessThanOrEqual(0);
      }
    }
    expect(maxDrawdown.p5.compareTo(ZERO)).toBeGreaterThanOrEqual(0);

    expect(ruinProbability).toBeGreaterThanOrEqual(0);
    expect(ruinProbability).toBeLessThanOrEqual(1);
  });

  it("rejects zero, negative, non-integer, and excessive path counts with InvalidPathCountError", async () => {
    const scenario = createTestScenario();

    for (const invalidCount of [0, -1, 1.5, MAX_PATHS + 1]) {
      await expect(
        runMultiPathBacktest(scenario, invalidCount, 42n)
      ).rejects.toBeInstanceOf(InvalidPathCountError);
    }
  });

  it("wraps a failing path in MultiPathExecutionError carrying its index, seed, and cause", async () => {
    const scenario = buildRegimeScenario("trending", {
      ...marketBase,
      steps: 24,
      market: { drift: "-0.2", volatility: "1" },
    });

    let caught: unknown;
    try {
      await runMultiPathBacktest(scenario, 3, 7n);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(MultiPathExecutionError);
    const error = caught as MultiPathExecutionError;
    expect(error.pathIndex).toBe(0);
    expect(error.seed).toBe(derivePathSeed(7n, 0));
    expect(error.causeError.kind).toBe("execution");
    expect(error.causeError.message).toContain("strictly positive");
    expect(error.message).toContain("Multi-path backtest failed on path 0");
  });

  it("marks a path ruined when its snapshot, final value, or final equity reaches zero or below", async () => {
    const scenario = buildRegimeScenario("trending", {
      ...marketBase,
      steps: 6,
      market: { drift: "-0.3", volatility: "0.5" },
    });
    const pathCount = 30;

    const result = await runMultiPathBacktest(scenario, pathCount, 7n);
    const ruinedPaths = result.paths.filter((path) => path.ruined);

    expect(ruinedPaths.length).toBeGreaterThan(0);
    expect(result.aggregate.ruinProbability).toBe(
      ruinedPaths.length / pathCount
    );
    for (const path of ruinedPaths) {
      const run = path.execution.result;
      const reachedZero =
        run.finalValue.compareTo(ZERO) <= 0 ||
        run.strategyEquity.compareTo(ZERO) <= 0 ||
        run.snapshots.some((snapshot) => snapshot.value.compareTo(ZERO) <= 0);
      expect(reachedZero).toBe(true);
    }
  });

  it("reports each path's maximum drawdown across the full equity series", async () => {
    const scenarios = [
      buildRegimeScenario("trending", {
        ...marketBase,
        steps: 6,
        market: { drift: "0.3", volatility: "0.01" },
      }),
      buildRegimeScenario("trending", {
        ...marketBase,
        steps: 12,
        market: { drift: "0.05", volatility: "0.01" },
      }),
      buildRegimeScenario("trending", {
        ...marketBase,
        steps: 6,
        market: { drift: "-0.3", volatility: "0.5" },
      }),
    ];

    for (const scenario of scenarios) {
      const result = await runMultiPathBacktest(scenario, 10, 7n);
      for (const path of result.paths) {
        const run = path.execution.result;
        const series = [
          run.initialCash,
          ...run.snapshots.map((snapshot) => snapshot.value),
          run.strategyEquity,
        ];
        expect(path.finalEquity.toString()).toBe(run.strategyEquity.toString());
        expect(path.maxDrawdown.toString()).toBe(
          maxDrawdownOfSeries(series).toString()
        );
      }
    }
  });
});
