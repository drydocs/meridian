import { describe, expect, it } from "vitest";
import { buildRegimeScenario } from "../regime-scenarios";
import { derivePathSeed } from "../rng";
import { FixedPointDecimal } from "../types";
import {
  InvalidPathCountError,
  MAX_PATHS,
  runMultiPathBacktest,
} from "./multi-path";
import type { PercentileSummary } from "./multi-path";

const ZERO = FixedPointDecimal.fromStroops(0n);

function describePercentiles(summary: PercentileSummary): string[] {
  return [summary.p5, summary.p25, summary.p50, summary.p75, summary.p95].map(
    (value) => value.toString()
  );
}

function createTestScenario() {
  return buildRegimeScenario("trending", {
    window: {
      start: "2024-01-01T00:00:00Z",
      end: "2024-01-01T06:00:00Z",
      step: "PT1H",
    },
    startingCapital: "10000",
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
});
