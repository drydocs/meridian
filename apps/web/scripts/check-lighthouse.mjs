#!/usr/bin/env node
/**
 * Meridian Lighthouse Mobile Performance Gate (#1573).
 *
 * Runs lighthouse@12.8.2 three times against <base-url> using the same
 * capture settings as apps/web/lighthouse/README.md, takes the MEDIAN of each
 * score and metric, prints one summary table, and exits with code 1 when any
 * median falls outside the fixed thresholds below.
 *
 * Usage:
 *   node apps/web/scripts/check-lighthouse.mjs http://localhost:3000/app/
 *
 * The script builds nothing itself; callers must start the preview server
 * before invoking it.
 *
 * Thresholds (deliberately conservative — flag material regressions, not noise):
 *   Performance          ≥ 0.85
 *   Accessibility        ≥ 0.95
 *   Best practices       ≥ 0.90
 *   LCP (ms)             ≤ 3000
 *   CLS                  ≤ 0.10
 *   TBT (ms)             ≤ 300
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// Thresholds
// ---------------------------------------------------------------------------

export const THRESHOLDS = {
  performance: { min: 0.85, label: "Performance score" },
  accessibility: { min: 0.95, label: "Accessibility score" },
  "best-practices": { min: 0.9, label: "Best-practices score" },
  "largest-contentful-paint": { max: 3000, label: "LCP (ms)" },
  "cumulative-layout-shift": { max: 0.1, label: "CLS" },
  "total-blocking-time": { max: 300, label: "TBT (ms)" },
};

// ---------------------------------------------------------------------------
// Lighthouse capture flags (must match README capture settings)
// ---------------------------------------------------------------------------

const LIGHTHOUSE_FLAGS = [
  "--form-factor=mobile",
  "--throttling-method=simulate",
  "--screenEmulation.mobile=true",
  "--screenEmulation.width=390",
  "--screenEmulation.height=844",
  "--screenEmulation.deviceScaleFactor=3",
  "--output=json",
  "--quiet",
  "--chrome-flags=--headless --no-sandbox --disable-dev-shm-usage",
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Runs one Lighthouse pass and returns the parsed JSON report.
 *
 * lighthouse@12.8.2 is not a checked-in dependency (matching the README's
 * capture instructions); it is invoked through npx so the pinned version is
 * fetched on demand.
 */
export function runOnce(baseUrl, outputPath) {
  const flags = [...LIGHTHOUSE_FLAGS, `--output-path=${outputPath}`];
  execFileSync("npx", ["--yes", "lighthouse@12.8.2", baseUrl, ...flags], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(readFileSync(outputPath, "utf8"));
}

/**
 * Extracts score and metric values from a parsed Lighthouse report.
 *
 * Returns:
 *   {
 *     scores: { performance, accessibility, 'best-practices' },
 *     metrics: { 'largest-contentful-paint', 'cumulative-layout-shift',
 *                'total-blocking-time', ... }
 *   }
 */
export function extractValues(report) {
  const scores = {};
  for (const [id, cat] of Object.entries(report.categories ?? {})) {
    scores[id] = cat.score ?? null;
  }

  const metrics = {};
  for (const id of [
    "largest-contentful-paint",
    "cumulative-layout-shift",
    "total-blocking-time",
    "first-contentful-paint",
    "speed-index",
    "interactive",
  ]) {
    const audit = report.audits?.[id];
    metrics[id] =
      typeof audit?.numericValue === "number" ? audit.numericValue : null;
  }

  return { scores, metrics };
}

/**
 * Returns the median value of a sorted array of numbers, or null when the
 * array is empty or contains only nulls.
 */
export function median(values) {
  const nums = values.filter((v) => v !== null && Number.isFinite(v));
  if (nums.length === 0) return null;
  nums.sort((a, b) => a - b);
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 === 0 ? (nums[mid - 1] + nums[mid]) / 2 : nums[mid];
}

/**
 * Given an array of extracted-value objects from multiple runs, computes
 * median scores and metrics.
 */
export function computeMedians(runs) {
  const scoreKeys = Object.keys(runs[0].scores);
  const metricKeys = Object.keys(runs[0].metrics);

  const scores = {};
  for (const key of scoreKeys) {
    scores[key] = median(runs.map((r) => r.scores[key]));
  }

  const metrics = {};
  for (const key of metricKeys) {
    metrics[key] = median(runs.map((r) => r.metrics[key]));
  }

  return { scores, metrics };
}

/**
 * Checks median scores and metrics against THRESHOLDS.
 *
 * Returns an array of failure descriptions. Empty array = all passed.
 */
export function checkThresholds(medians) {
  const failures = [];

  for (const [key, threshold] of Object.entries(THRESHOLDS)) {
    const value =
      medians.scores[key] !== undefined
        ? medians.scores[key]
        : medians.metrics[key];

    if (value === null || value === undefined) {
      failures.push(`${threshold.label}: no data`);
      continue;
    }

    if ("min" in threshold && value < threshold.min) {
      failures.push(
        `${threshold.label}: ${value.toFixed(2)} < threshold ${threshold.min}`
      );
    }
    if ("max" in threshold && value > threshold.max) {
      failures.push(
        `${threshold.label}: ${key === "cumulative-layout-shift" ? value.toFixed(3) : Math.round(value)} > threshold ${threshold.max}`
      );
    }
  }

  return failures;
}

/**
 * Prints a compact summary table of median scores and core metrics.
 */
export function printSummary(medians) {
  console.log("\n=== Meridian Lighthouse Mobile Gate ===\n");
  console.log("Median scores:");
  for (const [key, val] of Object.entries(medians.scores)) {
    const threshold = THRESHOLDS[key];
    const marker =
      threshold && "min" in threshold && val !== null && val < threshold.min
        ? "  ❌"
        : "  ✓";
    console.log(
      `  ${key.padEnd(20)} ${val !== null ? val.toFixed(2) : "n/a"}${marker}`
    );
  }

  console.log("\nMedian metrics:");
  const metricDisplay = {
    "largest-contentful-paint": { label: "LCP", unit: "ms" },
    "cumulative-layout-shift": { label: "CLS", unit: "" },
    "total-blocking-time": { label: "TBT", unit: "ms" },
    "first-contentful-paint": { label: "FCP", unit: "ms" },
    "speed-index": { label: "SI", unit: "ms" },
    interactive: { label: "TTI", unit: "ms" },
  };
  for (const [key, { label, unit }] of Object.entries(metricDisplay)) {
    const val = medians.metrics[key];
    const threshold = THRESHOLDS[key];
    const marker =
      threshold && "max" in threshold && val !== null && val > threshold.max
        ? "  ❌"
        : "  ✓";
    const display =
      val !== null
        ? `${key === "cumulative-layout-shift" ? val.toFixed(3) : Math.round(val)}${unit ? " " + unit : ""}`
        : "n/a";
    console.log(`  ${label.padEnd(20)} ${display}${marker}`);
  }
  console.log("");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const isDirectExecution =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  const baseUrl = process.argv[2];
  if (!baseUrl) {
    console.error(
      "Usage: node apps/web/scripts/check-lighthouse.mjs <base-url>\n" +
        "  Example: node apps/web/scripts/check-lighthouse.mjs http://localhost:3000/app/"
    );
    process.exit(1);
  }

  const RUN_COUNT = 3;
  const runDir = resolve(
    tmpdir(),
    `meridian-lh-${randomBytes(4).toString("hex")}`
  );
  mkdirSync(runDir, { recursive: true });

  console.log(
    `Running Lighthouse ${RUN_COUNT}× against ${baseUrl} (mobile, simulated throttling)...\n`
  );

  const rawReports = [];
  const extractedRuns = [];

  for (let i = 1; i <= RUN_COUNT; i++) {
    const outputPath = resolve(runDir, `run-${i}.json`);
    console.log(`  Run ${i}/${RUN_COUNT}...`);
    try {
      const report = runOnce(baseUrl, outputPath);
      rawReports.push({ run: i, path: outputPath, report });
      extractedRuns.push(extractValues(report));
    } catch (err) {
      console.error(`\n❌ Lighthouse run ${i} failed: ${err.message}\n`);
      process.exit(1);
    }
  }

  const medians = computeMedians(extractedRuns);
  printSummary(medians);

  const failures = checkThresholds(medians);

  if (failures.length > 0) {
    console.error("❌ LIGHTHOUSE GATE FAILED — thresholds not met:");
    for (const f of failures) {
      console.error(`   • ${f}`);
    }
    console.error("");
    process.exit(1);
  }

  console.log("✅ Lighthouse gate PASSED — all thresholds met.\n");

  // Write a compact summary of the raw report paths for the artifact step.
  const summaryPath = resolve(runDir, "summary.json");
  writeFileSync(
    summaryPath,
    JSON.stringify({ runDir, medians, failures, passed: true }, null, 2) + "\n"
  );
  console.log(`Raw reports: ${runDir}\n`);
}
