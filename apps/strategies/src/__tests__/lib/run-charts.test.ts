import { describe, expect, it } from "vitest";
import { FixedPointDecimal } from "@meridian/strategies";
import {
  deriveRunChartSeries,
  formatChartNumber,
  formatChartPercent,
  formatChartSignedNumber,
  formatChartTimestamp,
} from "../../lib/run-charts";
import type { ChartSnapshot } from "../../lib/run-charts";

function snap(
  timestamp: number,
  cash: string,
  value: string
): ChartSnapshot {
  return {
    timestamp,
    cash: FixedPointDecimal.fromString(cash),
    value: FixedPointDecimal.fromString(value),
  };
}

describe("deriveRunChartSeries", () => {
  it("returns an empty series with hasEnoughData=false for no snapshots", () => {
    const series = deriveRunChartSeries([]);
    expect(series.points).toEqual([]);
    expect(series.hasEnoughData).toBe(false);
  });

  it("returns one point with hasEnoughData=false for a single-point run", () => {
    const series = deriveRunChartSeries(
      [snap(1_700_000_000_000, "400", "1000")],
      FixedPointDecimal.fromString("1000")
    );

    expect(series.hasEnoughData).toBe(false);
    expect(series.points).toHaveLength(1);
    expect(series.points[0]).toEqual({
      timestamp: 1_700_000_000_000,
      value: 1000,
      pnl: 0,
      cash: 400,
      positionValue: 600,
      drawdownPct: 0,
    });
  });

  it("derives value, cumulative PnL, cash/position split, and drawdown from snapshots", () => {
    const t0 = Date.UTC(2026, 0, 1);
    const t1 = Date.UTC(2026, 0, 2);
    const t2 = Date.UTC(2026, 0, 3);
    const t3 = Date.UTC(2026, 0, 4);

    const series = deriveRunChartSeries(
      [
        snap(t0, "1000", "1000"),
        snap(t1, "200", "1250"),
        snap(t2, "200", "1000"),
        snap(t3, "300", "1100"),
      ],
      FixedPointDecimal.fromString("1000")
    );

    expect(series.hasEnoughData).toBe(true);
    expect(series.points).toHaveLength(4);

    expect(series.points[0]).toEqual({
      timestamp: t0,
      value: 1000,
      pnl: 0,
      cash: 1000,
      positionValue: 0,
      drawdownPct: 0,
    });
    expect(series.points[1]).toEqual({
      timestamp: t1,
      value: 1250,
      pnl: 250,
      cash: 200,
      positionValue: 1050,
      drawdownPct: 0,
    });
    expect(series.points[2]).toEqual({
      timestamp: t2,
      value: 1000,
      pnl: 0,
      cash: 200,
      positionValue: 800,
      drawdownPct: -20,
    });
    expect(series.points[3]).toEqual({
      timestamp: t3,
      value: 1100,
      pnl: 100,
      cash: 300,
      positionValue: 800,
      drawdownPct: -12,
    });
  });

  it("defaults PnL baseline to the first snapshot value when initialCash is omitted", () => {
    const series = deriveRunChartSeries([
      snap(1_000, "500", "950"),
      snap(2_000, "500", "1050"),
    ]);

    expect(series.points[0]?.pnl).toBe(0);
    expect(series.points[1]?.pnl).toBe(100);
  });

  it("handles non-positive opening value without throwing or producing NaN", () => {
    const series = deriveRunChartSeries([
      snap(1_000, "0", "0"),
      snap(2_000, "0", "0"),
    ]);

    expect(series.hasEnoughData).toBe(true);
    expect(series.points[0]?.drawdownPct).toBe(0);
    expect(series.points[1]?.drawdownPct).toBe(0);
  });
});

describe("chart formatters", () => {
  it("formats timestamps, numbers, signed numbers, and percentages", () => {
    expect(formatChartTimestamp(Date.UTC(2026, 0, 15))).toBe("Jan 15");
    expect(formatChartNumber(1234.5)).toBe("1,234.50");
    expect(formatChartSignedNumber(42.1)).toBe("+42.10");
    expect(formatChartSignedNumber(-42.1)).toBe("-42.10");
    expect(formatChartSignedNumber(0)).toBe("0.00");
    expect(formatChartPercent(-12.5)).toBe("-12.50%");
  });
});
