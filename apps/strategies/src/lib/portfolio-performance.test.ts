import { describe, expect, it } from "vitest";
import { buildPortfolioPerformance } from "./portfolio-performance";
import type { ValuationSnapshot } from "./portfolio-performance";

const T1 = "2026-01-01T00:00:00Z";
const T2 = "2026-01-02T00:00:00Z";
const T3 = "2026-01-03T00:00:00Z";

const snapshot = (
  runId: string,
  timestamp: string,
  values: Record<string, string>,
  prices: Record<string, string> = {}
): ValuationSnapshot => ({ runId, timestamp, values, prices });

/** [ISO time, quote total, USD total, runs] per point. */
function rows(snapshots: readonly ValuationSnapshot[]) {
  const performance = buildPortfolioPerformance(snapshots, "XLM");
  if (performance.kind !== "series") throw new Error("expected a series");
  return performance.points.map((point) => [
    new Date(point.timestampMs).toISOString().replace(".000Z", "Z"),
    point.quoteValue.toString(),
    point.usdValue.toString(),
    point.runCount,
  ]);
}

describe("buildPortfolioPerformance", () => {
  it("returns no points for an empty portfolio", () => {
    expect(rows([])).toEqual([]);
  });

  it("orders a single run's snapshots by time", () => {
    expect(
      rows([
        snapshot("a", T3, { XLM: "120", USD: "24" }),
        snapshot("a", T1, { XLM: "100", USD: "25" }),
        snapshot("a", T2, { XLM: "110", USD: "26" }),
      ])
    ).toEqual([
      [T1, "100", "25", 1],
      [T2, "110", "26", 1],
      [T3, "120", "24", 1],
    ]);
  });

  it("combines runs, holding each run's last recorded value", () => {
    expect(
      rows([
        snapshot("a", T1, { XLM: "100", USD: "25" }),
        snapshot("b", T2, { XLM: "50", USD: "10" }),
        snapshot("a", T3, { XLM: "90", USD: "18" }),
      ])
    ).toEqual([
      [T1, "100", "25", 1],
      [T2, "150", "35", 2],
      [T3, "140", "28", 2],
    ]);
  });

  it("merges snapshots taken at the same instant into one point", () => {
    expect(
      rows([
        snapshot("a", T1, { XLM: "100", USD: "25" }),
        snapshot("b", "2026-01-01T01:00:00+01:00", { XLM: "50", USD: "12.5" }),
      ])
    ).toEqual([[T1, "150", "37.5", 2]]);
  });

  it("converts a missing unit with the price stored in the same snapshot", () => {
    expect(
      rows([
        snapshot("a", T1, { USD: "100" }, { XLM: "0.25" }),
        snapshot("b", T2, { XLM: "100" }, { XLM: "0.5" }),
      ])
    ).toEqual([
      [T1, "400", "100", 1],
      [T2, "500", "150", 2],
    ]);
  });

  it.each([
    ["no price", { USD: "100" }, {}],
    ["a zero price", { USD: "100" }, { XLM: "0" }],
    ["no value in either unit", { EURC: "100" }, { XLM: "0.25" }],
  ])("names the snapshot that has %s", (_case, values, prices) => {
    expect(
      buildPortfolioPerformance(
        [
          snapshot("ok", T1, { XLM: "1", USD: "1" }),
          snapshot("bad", T2, values, prices),
        ],
        "XLM"
      )
    ).toEqual({ kind: "unvalued-snapshot", runId: "bad", timestamp: T2 });
  });
});
