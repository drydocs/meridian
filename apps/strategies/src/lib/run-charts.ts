import { Decimal } from "@meridian/strategies";
import type { BacktestSnapshot, FixedPointDecimal } from "@meridian/strategies";
import { SERIES_SCALE } from "./risk-series";

/** Snapshot fields needed to derive the single-run chart series. */
export type ChartSnapshot = Pick<
  BacktestSnapshot,
  "timestamp" | "cash" | "value"
>;

export interface RunChartPoint {
  readonly timestamp: number;
  readonly value: number;
  readonly pnl: number;
  readonly cash: number;
  readonly positionValue: number;
  /** Running drawdown percentage (0 at peak, negative below peak). */
  readonly drawdownPct: number;
}

export interface RunChartSeries {
  readonly points: readonly RunChartPoint[];
  /** A line or area chart requires at least two points. */
  readonly hasEnoughData: boolean;
}

/**
 * Converts a fixed-point or high-precision decimal to a chart-safe JS number
 * at the rendering boundary only.
 */
export function toChartNumber(value: FixedPointDecimal | Decimal): number {
  const numeric = Number(value.toString());
  return Number.isFinite(numeric) ? numeric : 0;
}

/**
 * Derives portfolio value, cumulative PnL, cash vs. position value, and
 * running drawdown percentage from a run's snapshots.
 *
 * All arithmetic stays in fixed-point / Decimal; conversion to `number`
 * happens only when building the final chart point.
 */
export function deriveRunChartSeries(
  snapshots: readonly ChartSnapshot[],
  initialCash?: FixedPointDecimal
): RunChartSeries {
  if (snapshots.length === 0) {
    return { points: [], hasEnoughData: false };
  }

  const baseline = initialCash ?? snapshots[0]!.value;
  const one = Decimal.one(SERIES_SCALE);
  const hundred = Decimal.fromString("100", SERIES_SCALE);
  let peak: Decimal | undefined;

  const points: RunChartPoint[] = snapshots.map((snapshot) => {
    const pnl = snapshot.value.sub(baseline);
    const positionValue = snapshot.value.sub(snapshot.cash);

    const valueDec = Decimal.fromStroops(snapshot.value.toStroops()).rescale(
      SERIES_SCALE
    );
    if (peak === undefined || valueDec.gt(peak)) {
      peak = valueDec;
    }

    const drawdownPctDec = peak.isPositive()
      ? valueDec.div(peak).sub(one).mul(hundred)
      : Decimal.zero(SERIES_SCALE);

    return {
      timestamp: snapshot.timestamp,
      value: toChartNumber(snapshot.value),
      pnl: toChartNumber(pnl),
      cash: toChartNumber(snapshot.cash),
      positionValue: toChartNumber(positionValue),
      drawdownPct: toChartNumber(drawdownPctDec),
    };
  });

  return {
    points,
    hasEnoughData: points.length >= 2,
  };
}

export function formatChartTimestamp(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return String(ms);
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function formatChartTooltipTimestamp(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return String(ms);
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });
}

export function formatChartNumber(value: number, fractionDigits = 2): string {
  return value.toLocaleString("en-US", {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
}

export function formatChartSignedNumber(
  value: number,
  fractionDigits = 2
): string {
  const prefix = value > 0 ? "+" : "";
  return `${prefix}${formatChartNumber(value, fractionDigits)}`;
}

export function formatChartPercent(value: number, fractionDigits = 2): string {
  return `${formatChartNumber(value, fractionDigits)}%`;
}
