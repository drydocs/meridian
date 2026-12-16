/**
 * Unit tests for apps/web/scripts/check-lighthouse.mjs (#1573).
 *
 * Tests the pure comparison functions (extractValues, median, computeMedians,
 * checkThresholds) using recorded report fixtures. No browser is launched.
 */
import { describe, it, expect } from "vitest";
import {
  extractValues,
  median,
  computeMedians,
  checkThresholds,
  THRESHOLDS,
} from "../../scripts/check-lighthouse.mjs";

// ---------------------------------------------------------------------------
// Minimal recorded report fixtures
// ---------------------------------------------------------------------------

function makeReport(overrides: {
  performance?: number;
  accessibility?: number;
  "best-practices"?: number;
  lcp?: number;
  cls?: number;
  tbt?: number;
}) {
  const perf = overrides.performance ?? 0.94;
  const a11y = overrides.accessibility ?? 0.98;
  const bp = overrides["best-practices"] ?? 0.96;
  const lcp = overrides.lcp ?? 2247;
  const cls = overrides.cls ?? 0.07;
  const tbt = overrides.tbt ?? 160;

  return {
    categories: {
      performance: { score: perf },
      accessibility: { score: a11y },
      "best-practices": { score: bp },
      seo: { score: 1 },
    },
    audits: {
      "largest-contentful-paint": { numericValue: lcp },
      "cumulative-layout-shift": { numericValue: cls },
      "total-blocking-time": { numericValue: tbt },
      "first-contentful-paint": { numericValue: 2074 },
      "speed-index": { numericValue: 2074 },
      interactive: { numericValue: 2384 },
    },
  };
}

// Three passes modelled on the real baseline — good scores on all three.
const PASSING_REPORTS = [
  makeReport({ performance: 0.94, lcp: 2200, cls: 0.07, tbt: 160 }),
  makeReport({ performance: 0.93, lcp: 2300, cls: 0.08, tbt: 155 }),
  makeReport({ performance: 0.95, lcp: 2250, cls: 0.06, tbt: 170 }),
];

// Three passes where performance tanked and LCP blew past the threshold.
const FAILING_REPORTS = [
  makeReport({ performance: 0.8, lcp: 3200, cls: 0.07, tbt: 160 }),
  makeReport({ performance: 0.82, lcp: 3100, cls: 0.08, tbt: 155 }),
  makeReport({ performance: 0.81, lcp: 3150, cls: 0.06, tbt: 170 }),
];

// ---------------------------------------------------------------------------
// median()
// ---------------------------------------------------------------------------

describe("median", () => {
  it("returns null for an empty array", () => {
    expect(median([])).toBeNull();
  });

  it("returns the middle value for an odd-length array", () => {
    expect(median([1, 3, 2])).toBe(2);
  });

  it("returns the average of the two middle values for an even-length array", () => {
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });

  it("filters null/undefined and returns null when only nulls remain", () => {
    expect(median([null, null])).toBeNull();
  });

  it("computes the median of mixed null/number arrays ignoring nulls", () => {
    expect(median([10, null, 20])).toBe(15);
  });
});

// ---------------------------------------------------------------------------
// extractValues()
// ---------------------------------------------------------------------------

describe("extractValues", () => {
  it("extracts performance and accessibility scores from a report", () => {
    const report = makeReport({ performance: 0.94, accessibility: 0.98 });
    const { scores } = extractValues(report);
    expect(scores.performance).toBe(0.94);
    expect(scores.accessibility).toBe(0.98);
  });

  it("extracts LCP, CLS, TBT numeric values", () => {
    const report = makeReport({ lcp: 2247, cls: 0.073, tbt: 160 });
    const { metrics } = extractValues(report);
    expect(metrics["largest-contentful-paint"]).toBe(2247);
    expect(metrics["cumulative-layout-shift"]).toBe(0.073);
    expect(metrics["total-blocking-time"]).toBe(160);
  });

  it("sets a metric to null when the audit is missing", () => {
    const report = makeReport({});
    // Remove the LCP audit.
    delete (report.audits as Record<string, unknown>)[
      "largest-contentful-paint"
    ];
    const { metrics } = extractValues(report);
    expect(metrics["largest-contentful-paint"]).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// computeMedians()
// ---------------------------------------------------------------------------

describe("computeMedians", () => {
  it("produces the median performance score over three runs", () => {
    const runs = PASSING_REPORTS.map(extractValues);
    const medians = computeMedians(runs);
    // Values are 0.93, 0.94, 0.95 → median = 0.94
    expect(medians.scores.performance).toBe(0.94);
  });

  it("produces the median LCP over three runs", () => {
    const runs = PASSING_REPORTS.map(extractValues);
    const medians = computeMedians(runs);
    // LCP values: 2200, 2250, 2300 → median = 2250
    expect(medians.metrics["largest-contentful-paint"]).toBe(2250);
  });
});

// ---------------------------------------------------------------------------
// checkThresholds()
// ---------------------------------------------------------------------------

describe("checkThresholds", () => {
  it("returns an empty array when all medians are within thresholds", () => {
    const runs = PASSING_REPORTS.map(extractValues);
    const medians = computeMedians(runs);
    const failures = checkThresholds(medians);
    expect(failures).toHaveLength(0);
  });

  it("reports a failure when performance drops below 0.85", () => {
    const runs = FAILING_REPORTS.map(extractValues);
    const medians = computeMedians(runs);
    const failures = checkThresholds(medians);
    const perfFailure = failures.find((f) => f.includes("Performance score"));
    expect(perfFailure).toBeDefined();
  });

  it("reports a failure when LCP exceeds 3000 ms", () => {
    const runs = FAILING_REPORTS.map(extractValues);
    const medians = computeMedians(runs);
    const failures = checkThresholds(medians);
    const lcpFailure = failures.find((f) => f.includes("LCP"));
    expect(lcpFailure).toBeDefined();
  });

  it("does not report a CLS failure when CLS is below the 0.10 threshold", () => {
    const runs = PASSING_REPORTS.map(extractValues);
    const medians = computeMedians(runs);
    const failures = checkThresholds(medians);
    const clsFailure = failures.find((f) => f.includes("CLS"));
    expect(clsFailure).toBeUndefined();
  });

  it("covers all six threshold keys", () => {
    expect(Object.keys(THRESHOLDS)).toEqual([
      "performance",
      "accessibility",
      "best-practices",
      "largest-contentful-paint",
      "cumulative-layout-shift",
      "total-blocking-time",
    ]);
  });

  it("flags accessibility when it drops below 0.95", () => {
    const runs = [
      makeReport({ accessibility: 0.92 }),
      makeReport({ accessibility: 0.93 }),
      makeReport({ accessibility: 0.91 }),
    ].map(extractValues);
    const medians = computeMedians(runs);
    const failures = checkThresholds(medians);
    expect(failures.some((f) => f.includes("Accessibility"))).toBe(true);
  });

  it("flags TBT when it exceeds 300 ms", () => {
    const runs = [
      makeReport({ tbt: 350 }),
      makeReport({ tbt: 360 }),
      makeReport({ tbt: 340 }),
    ].map(extractValues);
    const medians = computeMedians(runs);
    const failures = checkThresholds(medians);
    expect(failures.some((f) => f.includes("TBT"))).toBe(true);
  });
});
