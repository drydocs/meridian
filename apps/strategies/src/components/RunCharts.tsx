import { useMemo } from "react";
import type { ReactNode } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { BRAND_COLORS } from "@meridian/brand";
import type { FixedPointDecimal } from "@meridian/strategies";
import {
  deriveRunChartSeries,
  formatChartNumber,
  formatChartPercent,
  formatChartSignedNumber,
  formatChartTimestamp,
  formatChartTooltipTimestamp,
} from "../lib/run-charts";
import type { ChartSnapshot, RunChartPoint } from "../lib/run-charts";

const GRID_STROKE = "rgba(240, 244, 255, 0.08)";
const TICK_STYLE = {
  fill: "rgba(240, 244, 255, 0.55)",
  fontSize: 11,
  fontFamily: "var(--font-mono)",
};
const TOOLTIP_CONTENT_STYLE = {
  background: "var(--brand-night)",
  border: "1px solid var(--color-border)",
  borderRadius: 8,
  fontSize: 12,
  fontFamily: "var(--font-mono)",
  color: "var(--color-text)",
};
const TOOLTIP_LABEL_STYLE = {
  color: "var(--color-muted)",
  marginBottom: 4,
};

const COLOR_ENTRY = BRAND_COLORS.entry;
const COLOR_SETTLED = BRAND_COLORS.settled;
const COLOR_DRAWDOWN = "#fca5a5";

export interface ChartEmptyStateProps {
  readonly pointCount: number;
  readonly testId?: string;
}

export function ChartEmptyState({
  pointCount,
  testId = "chart-empty-state",
}: ChartEmptyStateProps) {
  return (
    <div className="chart-empty" data-testid={testId} role="status">
      <p className="chart-empty__title">Not enough data to plot</p>
      <p className="chart-empty__body">
        {pointCount === 0
          ? "This run has no snapshots."
          : "This run has only one snapshot. At least two snapshots are needed to draw a time series."}
      </p>
    </div>
  );
}

interface ChartCardProps {
  readonly title: string;
  readonly description: string;
  readonly testId: string;
  readonly points: readonly RunChartPoint[];
  readonly legend?: ReactNode;
  readonly children: ReactNode;
}

function ChartCard({
  title,
  description,
  testId,
  points,
  legend,
  children,
}: ChartCardProps) {
  const hasEnoughData = points.length >= 2;

  return (
    <article className="chart-card" data-testid={testId}>
      <div className="chart-card__header">
        <div>
          <h4 className="chart-card__title">{title}</h4>
          <p className="chart-card__description">{description}</p>
        </div>
        {hasEnoughData && legend}
      </div>
      {hasEnoughData ? (
        <div
          className="chart-card__canvas"
          role="img"
          aria-label={`${title} chart`}
          data-testid={`${testId}-canvas`}
        >
          {children}
        </div>
      ) : (
        <ChartEmptyState
          pointCount={points.length}
          testId={`${testId}-empty`}
        />
      )}
    </article>
  );
}

export interface SeriesChartProps {
  readonly points: readonly RunChartPoint[];
}

export function PortfolioValueChart({ points }: SeriesChartProps) {
  return (
    <ChartCard
      title="Portfolio value"
      description="Total marked portfolio value over time."
      testId="chart-portfolio-value"
      points={points}
    >
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart
          data={[...points]}
          margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
        >
          <CartesianGrid stroke={GRID_STROKE} vertical={false} />
          <XAxis
            dataKey="timestamp"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            tickFormatter={formatChartTimestamp}
            tick={TICK_STYLE}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            width={64}
            tickFormatter={(v: number) => formatChartNumber(v, 0)}
            tick={TICK_STYLE}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip
            labelFormatter={(ms) => formatChartTooltipTimestamp(Number(ms))}
            formatter={(value) => [
              formatChartNumber(Number(value), 2),
              "Portfolio value",
            ]}
            contentStyle={TOOLTIP_CONTENT_STYLE}
            labelStyle={TOOLTIP_LABEL_STYLE}
          />
          <Area
            type="monotone"
            dataKey="value"
            stroke={COLOR_ENTRY}
            fill={COLOR_ENTRY}
            fillOpacity={0.18}
            strokeWidth={1.75}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}

export function CumulativePnlChart({ points }: SeriesChartProps) {
  return (
    <ChartCard
      title="Cumulative PnL"
      description="Net profit or loss relative to starting capital."
      testId="chart-cumulative-pnl"
      points={points}
    >
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart
          data={[...points]}
          margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
        >
          <CartesianGrid stroke={GRID_STROKE} vertical={false} />
          <XAxis
            dataKey="timestamp"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            tickFormatter={formatChartTimestamp}
            tick={TICK_STYLE}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            width={64}
            tickFormatter={(v: number) => formatChartSignedNumber(v, 0)}
            tick={TICK_STYLE}
            axisLine={false}
            tickLine={false}
          />
          <ReferenceLine y={0} stroke="rgba(240, 244, 255, 0.25)" />
          <Tooltip
            labelFormatter={(ms) => formatChartTooltipTimestamp(Number(ms))}
            formatter={(value) => [
              formatChartSignedNumber(Number(value), 2),
              "Cumulative PnL",
            ]}
            contentStyle={TOOLTIP_CONTENT_STYLE}
            labelStyle={TOOLTIP_LABEL_STYLE}
          />
          <Area
            type="monotone"
            dataKey="pnl"
            stroke={COLOR_SETTLED}
            fill={COLOR_SETTLED}
            fillOpacity={0.18}
            strokeWidth={1.75}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}

export function CashAndPositionChart({ points }: SeriesChartProps) {
  const legend = (
    <ul className="chart-legend" aria-label="Series legend">
      <li className="chart-legend__item">
        <span
          className="chart-legend__swatch"
          style={{ background: COLOR_ENTRY }}
          aria-hidden="true"
        />
        Cash
      </li>
      <li className="chart-legend__item">
        <span
          className="chart-legend__swatch"
          style={{ background: COLOR_SETTLED }}
          aria-hidden="true"
        />
        Position value
      </li>
    </ul>
  );

  return (
    <ChartCard
      title="Cash and position value"
      description="Breakdown of marked portfolio value between cash and open positions."
      testId="chart-cash-position"
      points={points}
      legend={legend}
    >
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart
          data={[...points]}
          margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
        >
          <CartesianGrid stroke={GRID_STROKE} vertical={false} />
          <XAxis
            dataKey="timestamp"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            tickFormatter={formatChartTimestamp}
            tick={TICK_STYLE}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            width={64}
            tickFormatter={(v: number) => formatChartNumber(v, 0)}
            tick={TICK_STYLE}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip
            labelFormatter={(ms) => formatChartTooltipTimestamp(Number(ms))}
            formatter={(value, name) => [
              formatChartNumber(Number(value), 2),
              name === "cash" ? "Cash" : "Position value",
            ]}
            contentStyle={TOOLTIP_CONTENT_STYLE}
            labelStyle={TOOLTIP_LABEL_STYLE}
          />
          <Area
            type="monotone"
            dataKey="cash"
            stackId="allocation"
            stroke={COLOR_ENTRY}
            fill={COLOR_ENTRY}
            fillOpacity={0.22}
            strokeWidth={1.5}
            isAnimationActive={false}
          />
          <Area
            type="monotone"
            dataKey="positionValue"
            stackId="allocation"
            stroke={COLOR_SETTLED}
            fill={COLOR_SETTLED}
            fillOpacity={0.22}
            strokeWidth={1.5}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}

export function DrawdownChart({ points }: SeriesChartProps) {
  return (
    <ChartCard
      title="Drawdown"
      description="Running percentage decline from the highest prior portfolio value."
      testId="chart-drawdown"
      points={points}
    >
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart
          data={[...points]}
          margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
        >
          <CartesianGrid stroke={GRID_STROKE} vertical={false} />
          <XAxis
            dataKey="timestamp"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            tickFormatter={formatChartTimestamp}
            tick={TICK_STYLE}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            width={56}
            domain={["dataMin", 0]}
            tickFormatter={(v: number) => formatChartPercent(v, 1)}
            tick={TICK_STYLE}
            axisLine={false}
            tickLine={false}
          />
          <ReferenceLine y={0} stroke="rgba(240, 244, 255, 0.25)" />
          <Tooltip
            labelFormatter={(ms) => formatChartTooltipTimestamp(Number(ms))}
            formatter={(value) => [
              formatChartPercent(Number(value), 2),
              "Drawdown",
            ]}
            contentStyle={TOOLTIP_CONTENT_STYLE}
            labelStyle={TOOLTIP_LABEL_STYLE}
          />
          <Area
            type="monotone"
            dataKey="drawdownPct"
            stroke={COLOR_DRAWDOWN}
            fill={COLOR_DRAWDOWN}
            fillOpacity={0.18}
            strokeWidth={1.75}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}

export interface RunChartsPanelProps {
  readonly snapshots: readonly ChartSnapshot[];
  readonly initialCash?: FixedPointDecimal;
}

/**
 * Presentation-only panel rendering portfolio value, cumulative PnL,
 * cash vs. position value, and drawdown charts for a single completed run.
 */
export function RunChartsPanel({
  snapshots,
  initialCash,
}: RunChartsPanelProps) {
  const { points, hasEnoughData } = useMemo(
    () => deriveRunChartSeries(snapshots, initialCash),
    [snapshots, initialCash]
  );

  return (
    <section
      className="panel charts-panel"
      aria-labelledby="charts-panel-title"
      data-testid="run-charts-panel"
    >
      <div className="charts-panel__header">
        <h3 className="charts-panel__title" id="charts-panel-title">
          Performance series
        </h3>
        <p className="charts-panel__description">
          Derived from the run&apos;s {snapshots.length}{" "}
          {snapshots.length === 1 ? "snapshot" : "snapshots"}.
        </p>
      </div>

      {hasEnoughData ? (
        <div className="charts-panel__grid">
          <PortfolioValueChart points={points} />
          <CumulativePnlChart points={points} />
          <CashAndPositionChart points={points} />
          <DrawdownChart points={points} />
        </div>
      ) : (
        <ChartEmptyState pointCount={points.length} testId="run-charts-empty" />
      )}
    </section>
  );
}
