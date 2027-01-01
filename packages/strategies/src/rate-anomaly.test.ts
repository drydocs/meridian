import { describe, expect, it } from "vitest";
import { Decimal } from "./decimal";
import { TimeSeries } from "./time-series";
import {
  detectRateAnomalies,
  type RateAnomalyConfig,
} from "./rate-anomaly";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function rateSeries(
  rates: readonly number[],
  options: { intervalMs?: number; scale?: number } = {}
): TimeSeries {
  const intervalMs = options.intervalMs ?? 1_000;
  const scale = options.scale ?? 7;
  return TimeSeries.from(
    rates.map((r, index) => ({
      timestampMs: index * intervalMs,
      value: Decimal.fromString(r.toFixed(scale), scale),
    })),
    { intervalMs, scale }
  );
}

// ---------------------------------------------------------------------------
// Step rule
// ---------------------------------------------------------------------------

describe("detectRateAnomalies – step rule", () => {
  it("flags a point whose absolute change from the previous point exceeds maxStep", () => {
    // 0.05 → 0.051 (change 0.001) → 0.09 (change 0.039) → 0.089 (change -0.001)
    // Only the third point exceeds maxStep 0.02.
    const series = rateSeries([0.05, 0.051, 0.09, 0.089]);
    const result = detectRateAnomalies(series, { step: { maxStep: 0.02 } });

    expect(result).toHaveLength(1);
    expect(result[0]!.timestampMs).toBe(2_000);
    expect(result[0]!.rule).toBe("step");
    expect(result[0]!.value).toBeCloseTo(0.09, 5);
    expect(result[0]!.change).toBeCloseTo(0.039, 5);
  });

  it("does not fire when every step is within maxStep", () => {
    const series = rateSeries([0.05, 0.051, 0.052, 0.053]);
    expect(
      detectRateAnomalies(series, { step: { maxStep: 0.005 } })
    ).toHaveLength(0);
  });

  it("fires for a negative step that exceeds maxStep in absolute terms", () => {
    const series = rateSeries([0.09, 0.05]);
    const result = detectRateAnomalies(series, { step: { maxStep: 0.02 } });

    expect(result).toHaveLength(1);
    expect(result[0]!.change).toBeCloseTo(-0.04, 5);
    expect(result[0]!.rule).toBe("step");
  });

  it("does not check the first point (no predecessor)", () => {
    const series = rateSeries([0.99]);
    expect(
      detectRateAnomalies(series, { step: { maxStep: 0 } })
    ).toHaveLength(0);
  });

  it("step within maxStep does not fire", () => {
    // 0.05 → 0.06: change = 0.01, maxStep = 0.05 → no fire.
    const series = rateSeries([0.05, 0.06]);
    expect(
      detectRateAnomalies(series, { step: { maxStep: 0.05 } })
    ).toHaveLength(0);
  });

  it("flags multiple breaching points in one pass", () => {
    const series = rateSeries([0.05, 0.09, 0.05, 0.09]);
    const result = detectRateAnomalies(series, { step: { maxStep: 0.02 } });

    expect(result).toHaveLength(3);
    expect(result.every((a) => a.rule === "step")).toBe(true);
  });

  it("validates maxStep: rejects negative values", () => {
    const series = rateSeries([0.05, 0.06]);
    expect(() =>
      detectRateAnomalies(series, { step: { maxStep: -1 } })
    ).toThrow(RangeError);
  });

  it("validates maxStep: rejects NaN", () => {
    const series = rateSeries([0.05, 0.06]);
    expect(() =>
      detectRateAnomalies(series, { step: { maxStep: NaN } })
    ).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------------------
// Z-score rule
// ---------------------------------------------------------------------------

describe("detectRateAnomalies – z-score rule", () => {
  it("flags a point that lies more than zThreshold standard deviations from the trailing mean", () => {
    // Window of 4 at index 4: [0.04, 0.06, 0.04, 0.06]. Mean=0.05, deviations=[-0.01,+0.01,-0.01,+0.01], std=0.01.
    // Point 0.20 → z = (0.20 - 0.05) / 0.01 = 15 >> 1.5. Must fire.
    const series = rateSeries([0.04, 0.06, 0.04, 0.06, 0.20]);
    const result = detectRateAnomalies(series, {
      zScore: { window: 4, zThreshold: 1.5 },
    });

    expect(result.length).toBeGreaterThanOrEqual(1);
    const spike = result.find((a) => a.timestampMs === 4_000);
    expect(spike).toBeDefined();
    expect(spike!.rule).toBe("z-score");
  });

  it("does not fire when no point exceeds the z threshold", () => {
    // Near-constant series; every step is tiny relative to 3-sigma.
    const series = rateSeries([0.05, 0.06, 0.05, 0.06, 0.05]);
    // Window [0.05,0.06,0.05,0.06]: mean=0.055, deviations=[-0.005,+0.005,-0.005,+0.005], std=0.005.
    // Next point 0.05 → z = (0.05-0.055)/0.005 = -1. |z|=1 not > 3.
    expect(
      detectRateAnomalies(series, {
        zScore: { window: 4, zThreshold: 3 },
      })
    ).toHaveLength(0);
  });

  it("returns no z-score anomalies for a series shorter than the window and does not throw", () => {
    const short = rateSeries([0.05, 0.06]);
    expect(() => {
      const result = detectRateAnomalies(short, {
        zScore: { window: 10, zThreshold: 1 },
      });
      // Window is larger than available points; for index 1 the window is [0.05]
      // which is a single point: std=0, z=0. No fire.
      expect(result).toHaveLength(0);
    }).not.toThrow();
  });

  it("handles a series of exactly one point", () => {
    const single = rateSeries([0.05]);
    expect(
      detectRateAnomalies(single, {
        zScore: { window: 4, zThreshold: 1 },
      })
    ).toHaveLength(0);
  });

  it("zero variance in the window does not throw and does not fire", () => {
    // All preceding points are identical → std = 0 → z-score defined as 0.
    const series = rateSeries([0.05, 0.05, 0.05, 0.05, 0.05]);
    expect(() => {
      const result = detectRateAnomalies(series, {
        zScore: { window: 4, zThreshold: 1 },
      });
      expect(result).toHaveLength(0);
    }).not.toThrow();
  });

  it("zero variance guard: a spike on a flat window does not fire (z defined as 0)", () => {
    // Window [0.05, 0.05, 0.05]: all identical values → std rounds to effectively
    // zero via floating-point arithmetic. The guard clamps z to 0, so the point
    // never fires regardless of the spike magnitude.
    const series = rateSeries([0.05, 0.05, 0.05, 1.0]);
    const result = detectRateAnomalies(series, {
      zScore: { window: 3, zThreshold: 1 },
    });
    expect(result).toHaveLength(0);
  });

  it("validates window: must be >= 2", () => {
    const series = rateSeries([0.05, 0.06]);
    expect(() =>
      detectRateAnomalies(series, { zScore: { window: 1, zThreshold: 2 } })
    ).toThrow(RangeError);
    expect(() =>
      detectRateAnomalies(series, { zScore: { window: 0, zThreshold: 2 } })
    ).toThrow(RangeError);
  });

  it("validates zThreshold: rejects negative values", () => {
    const series = rateSeries([0.05, 0.06]);
    expect(() =>
      detectRateAnomalies(series, { zScore: { window: 2, zThreshold: -1 } })
    ).toThrow(RangeError);
  });

  it("validates zThreshold: rejects NaN", () => {
    const series = rateSeries([0.05, 0.06]);
    expect(() =>
      detectRateAnomalies(series, { zScore: { window: 2, zThreshold: NaN } })
    ).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------------------
// Both rules together
// ---------------------------------------------------------------------------

describe("detectRateAnomalies – both rules", () => {
  it("both rules may fire for the same point, returning two anomalies", () => {
    // Window [0.04, 0.06, 0.04, 0.06]: mean=0.05, std=0.01.
    // Point 0.50 → step: 0.50-0.06=0.44 > 0.1 ✓; z: (0.50-0.05)/0.01=45 > 2 ✓.
    const series = rateSeries([0.04, 0.06, 0.04, 0.06, 0.50]);
    const result = detectRateAnomalies(series, {
      step: { maxStep: 0.1 },
      zScore: { window: 4, zThreshold: 2 },
    });

    const atSpike = result.filter((a) => a.timestampMs === 4_000);
    expect(atSpike).toHaveLength(2);
    expect(atSpike.map((a) => a.rule).sort()).toEqual(["step", "z-score"]);
  });

  it("step anomaly appears before z-score anomaly when both fire", () => {
    const series = rateSeries([0.04, 0.06, 0.04, 0.06, 0.50]);
    const result = detectRateAnomalies(series, {
      step: { maxStep: 0.1 },
      zScore: { window: 4, zThreshold: 2 },
    });

    const atSpike = result.filter((a) => a.timestampMs === 4_000);
    expect(atSpike[0]!.rule).toBe("step");
    expect(atSpike[1]!.rule).toBe("z-score");
  });

  it("disabling a rule by omitting it produces no anomalies for that rule", () => {
    const series = rateSeries([0.05, 0.09, 0.05, 0.09]);
    const stepOnly = detectRateAnomalies(series, { step: { maxStep: 0.02 } });

    expect(stepOnly.every((a) => a.rule === "step")).toBe(true);
    expect(stepOnly.some((a) => a.rule === "z-score")).toBe(false);
  });

  it("passing null for a rule is equivalent to omitting it", () => {
    const series = rateSeries([0.05, 0.09, 0.05]);
    const withNull = detectRateAnomalies(series, {
      step: { maxStep: 0.02 },
      zScore: null,
    });
    const withOmit = detectRateAnomalies(series, { step: { maxStep: 0.02 } });

    expect(withNull).toEqual(withOmit);
  });
});

// ---------------------------------------------------------------------------
// Determinism
// ---------------------------------------------------------------------------

describe("detectRateAnomalies – determinism", () => {
  it("returns the same output for the same input on repeated calls", () => {
    const series = rateSeries([0.04, 0.06, 0.04, 0.06, 0.20]);
    const config: RateAnomalyConfig = {
      step: { maxStep: 0.05 },
      zScore: { window: 4, zThreshold: 1 },
    };

    const first = detectRateAnomalies(series, config);
    const second = detectRateAnomalies(series, config);

    expect(first).toEqual(second);
  });
});

// ---------------------------------------------------------------------------
// Empty series and edge cases
// ---------------------------------------------------------------------------

describe("detectRateAnomalies – edge cases", () => {
  it("returns an empty array for an empty series without throwing", () => {
    const empty = rateSeries([]);
    expect(
      detectRateAnomalies(empty, {
        step: { maxStep: 0.01 },
        zScore: { window: 3, zThreshold: 2 },
      })
    ).toHaveLength(0);
  });

  it("boundary: z-score well below threshold does not fire", () => {
    // Window [0.04, 0.06]: mean=0.05, std=0.01. Point 0.07 → z=2.0.
    // With zThreshold=3, |2.0| > 3 is false → no fire.
    const series = rateSeries([0.04, 0.06, 0.07]);
    const result = detectRateAnomalies(series, {
      zScore: { window: 2, zThreshold: 3 },
    });

    expect(result).toHaveLength(0);
  });

  it("anomaly carries a correct signed change for the z-score rule", () => {
    // Window [0.04, 0.06]: mean=0.05. Point 0.20 → change = 0.20-0.05 = 0.15 (positive).
    const series = rateSeries([0.04, 0.06, 0.20]);
    const result = detectRateAnomalies(series, {
      zScore: { window: 2, zThreshold: 1 },
    });

    const anomaly = result.find((a) => a.rule === "z-score");
    expect(anomaly).toBeDefined();
    expect(anomaly!.change).toBeGreaterThan(0);
  });

  it("short series with window larger than series length returns no anomalies", () => {
    // 3 points, window=10: at index 1 window=[0.05], at index 2 window=[0.05,0.06].
    // Both have std small enough that z never exceeds threshold=10.
    const series = rateSeries([0.05, 0.06, 0.07]);
    expect(
      detectRateAnomalies(series, { zScore: { window: 10, zThreshold: 10 } })
    ).toHaveLength(0);
  });
});
