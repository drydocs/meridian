import { describe, expect, it } from "vitest";
import { buildRegimeScenario } from "../regime-scenarios";
import { derivePathSeed } from "../rng";
import {
  InvalidPathCountError,
  MAX_PATHS,
  runMultiPathBacktest,
} from "./multi-path";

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
      expect(first.paths[i]!.finalEquity).toBe(second.paths[i]!.finalEquity);
      expect(first.paths[i]!.maxDrawdown).toBe(second.paths[i]!.maxDrawdown);
      expect(first.paths[i]!.ruined).toBe(second.paths[i]!.ruined);
    }

    expect(first.aggregate).toEqual(second.aggregate);
    expect(first.aggregate.pathCount).toBe(pathCount);

    const { finalEquity, maxDrawdown, ruinProbability } = first.aggregate;
    expect(finalEquity.p5).toBeLessThanOrEqual(finalEquity.p25);
    expect(finalEquity.p25).toBeLessThanOrEqual(finalEquity.p50);
    expect(finalEquity.p50).toBeLessThanOrEqual(finalEquity.p75);
    expect(finalEquity.p75).toBeLessThanOrEqual(finalEquity.p95);

    expect(maxDrawdown.p5).toBeGreaterThanOrEqual(0);
    expect(maxDrawdown.p5).toBeLessThanOrEqual(maxDrawdown.p25);
    expect(maxDrawdown.p25).toBeLessThanOrEqual(maxDrawdown.p50);
    expect(maxDrawdown.p50).toBeLessThanOrEqual(maxDrawdown.p75);
    expect(maxDrawdown.p75).toBeLessThanOrEqual(maxDrawdown.p95);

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
