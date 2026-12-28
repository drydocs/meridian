import { describe, expect, it } from "vitest";
import { niceTicks } from "./chart-scale";

describe("niceTicks", () => {
  it.each([
    [0, 100, [0, 50, 100]],
    [1000, 1100, [1000, 1050, 1100]],
    [-30, 60, [-50, 0, 50, 100]],
  ])("covers %d to %d with round steps", (min, max, expected) => {
    expect(niceTicks(min, max)).toEqual(expected);
  });

  it.each([0, 100, -5, 0.0000001])(
    "gives a flat series at %d a range",
    (value) => {
      const ticks = niceTicks(value, value);
      expect(ticks[0]).toBeLessThan(value);
      expect(ticks[ticks.length - 1]).toBeGreaterThan(value);
    }
  );
});
