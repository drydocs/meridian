import { useMemo, useState } from "react";
import type { PointerEvent } from "react";
import type { AssetSymbol, FixedPointDecimal } from "@meridian/strategies";
import { niceTicks } from "../lib/chart-scale";
import { formatDecimal } from "../lib/format";
import { buildPortfolioPerformance } from "../lib/portfolio-performance";
import type {
  PerformancePoint,
  ValuationSnapshot,
} from "../lib/portfolio-performance";

const WIDTH = 480;
const HEIGHT = 220;
const PLOT = { left: 72, right: 468, top: 12, bottom: 188 };

const axisNumber = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumSignificantDigits: 6,
});

function formatInstant(timestampMs: number): string {
  return `${new Date(timestampMs).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** The date, or the time when the whole axis is within one UTC day. */
function formatAxisInstants(startMs: number, endMs: number): [string, string] {
  const start = formatInstant(startMs);
  const end = formatInstant(endMs);
  return start.slice(0, 10) === end.slice(0, 10)
    ? [start.slice(11), end.slice(11)]
    : [start.slice(0, 10), end.slice(0, 10)];
}

function formatRunCount(count: number): string {
  return `${count} ${count === 1 ? "run" : "runs"}`;
}

interface UnitChartProps {
  readonly unit: string;
  readonly tone: "quote" | "usd";
  readonly points: readonly PerformancePoint[];
  readonly read: (point: PerformancePoint) => FixedPointDecimal;
  readonly activeIndex: number | null;
  readonly onActiveIndexChange: (index: number | null) => void;
}

function UnitChart({
  unit,
  tone,
  points,
  read,
  activeIndex,
  onActiveIndexChange,
}: UnitChartProps) {
  const first = points[0]!;
  const last = points[points.length - 1]!;
  // Pixel positions only; every displayed value stays fixed-point.
  const heights = points.map((point) => Number(read(point).toString()));
  const ticks = niceTicks(Math.min(...heights), Math.max(...heights));
  const low = ticks[0]!;
  const high = ticks[ticks.length - 1]!;
  const span = last.timestampMs - first.timestampMs;

  const [startLabel, endLabel] = formatAxisInstants(
    first.timestampMs,
    last.timestampMs
  );

  const x = (timestampMs: number) =>
    span === 0
      ? (PLOT.left + PLOT.right) / 2
      : PLOT.left +
        ((timestampMs - first.timestampMs) / span) * (PLOT.right - PLOT.left);
  const y = (value: number) =>
    PLOT.bottom - ((value - low) / (high - low)) * (PLOT.bottom - PLOT.top);

  const marks = points.map((point, index) => ({
    x: x(point.timestampMs),
    y: y(heights[index]!),
  }));
  // Steps, not slopes: a value holds until the next one is recorded.
  const path = marks
    .map((mark, index) =>
      index === 0 ? `M${mark.x},${mark.y}` : `H${mark.x}V${mark.y}`
    )
    .join("");

  const ordered = [...points].sort((left, right) =>
    read(left).compareTo(read(right))
  );
  const lowest = ordered[0]!;
  const highest = ordered[ordered.length - 1]!;
  const amount = (point: PerformancePoint) =>
    `${formatDecimal(read(point).toString())} ${unit}`;
  const description =
    points.length === 1
      ? `Net worth in ${unit}: ${amount(first)} at ${formatInstant(first.timestampMs)}, the only recorded snapshot.`
      : `Net worth in ${unit}, ${points.length} points: ${amount(first)} at ${formatInstant(first.timestampMs)} to ${amount(last)} at ${formatInstant(last.timestampMs)}. Lowest ${amount(lowest)}, highest ${amount(highest)}.`;

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const pointerX = ((event.clientX - box.left) / box.width) * WIDTH;
    let nearest = 0;
    marks.forEach((mark, index) => {
      if (
        Math.abs(mark.x - pointerX) < Math.abs(marks[nearest]!.x - pointerX)
      ) {
        nearest = index;
      }
    });
    onActiveIndexChange(nearest);
  };

  const activeMark = activeIndex === null ? undefined : marks[activeIndex];
  const activePoint = activeIndex === null ? undefined : points[activeIndex];

  return (
    <figure className={`performance-chart performance-chart--${tone}`}>
      <figcaption className="performance-chart__caption">
        <span className="performance-chart__unit">Net worth in {unit}</span>
        <span className="performance-chart__latest">{amount(last)}</span>
      </figcaption>
      <div className="performance-chart__plot">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          role="img"
          aria-label={description}
          data-testid={`performance-chart-${tone}`}
          onPointerMove={handlePointerMove}
          onPointerLeave={() => onActiveIndexChange(null)}
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line
                className="performance-chart__grid"
                x1={PLOT.left}
                x2={PLOT.right}
                y1={y(tick)}
                y2={y(tick)}
              />
              <text
                className="performance-chart__tick"
                x={PLOT.left - 8}
                y={y(tick)}
                textAnchor="end"
                dominantBaseline="middle"
              >
                {axisNumber.format(tick)}
              </text>
            </g>
          ))}
          {span === 0 ? (
            <text
              className="performance-chart__tick"
              x={marks[0]!.x}
              y={HEIGHT - 10}
              textAnchor="middle"
            >
              {formatInstant(first.timestampMs)}
            </text>
          ) : (
            <>
              <text
                className="performance-chart__tick"
                x={PLOT.left}
                y={HEIGHT - 10}
              >
                {startLabel}
              </text>
              <text
                className="performance-chart__tick"
                x={PLOT.right}
                y={HEIGHT - 10}
                textAnchor="end"
              >
                {endLabel}
              </text>
            </>
          )}
          {activeMark !== undefined && (
            <line
              className="performance-chart__crosshair"
              x1={activeMark.x}
              x2={activeMark.x}
              y1={PLOT.top}
              y2={PLOT.bottom}
            />
          )}
          <path className="performance-chart__line" d={path} />
          {[marks[marks.length - 1]!, activeMark].map(
            (mark, index) =>
              mark !== undefined && (
                <circle
                  key={index}
                  className="performance-chart__dot"
                  cx={mark.x}
                  cy={mark.y}
                  r={5}
                />
              )
          )}
        </svg>
        {activeMark !== undefined && activePoint !== undefined && (
          <div
            className={`performance-chart__tooltip ${activeMark.x > WIDTH / 2 ? "performance-chart__tooltip--left" : ""}`}
            style={{ left: `${(activeMark.x / WIDTH) * 100}%` }}
            aria-hidden="true"
            data-testid={`performance-tooltip-${tone}`}
          >
            <strong>{amount(activePoint)}</strong>
            <span>{formatInstant(activePoint.timestampMs)}</span>
            <span>{formatRunCount(activePoint.runCount)}</span>
          </div>
        )}
      </div>
    </figure>
  );
}

interface PortfolioPerformancePanelProps {
  readonly snapshots: readonly ValuationSnapshot[];
  readonly quoteAsset: AssetSymbol;
}

/**
 * Shows the portfolio's recorded net worth over time, in the quote asset and
 * in USD. The units get a chart each because their scales are unrelated.
 */
export function PortfolioPerformancePanel({
  snapshots,
  quoteAsset,
}: PortfolioPerformancePanelProps) {
  const performance = useMemo(
    () => buildPortfolioPerformance(snapshots, quoteAsset),
    [snapshots, quoteAsset]
  );
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  if (performance.kind === "series" && performance.points.length === 0) {
    return (
      <div className="empty-state" data-testid="empty-performance">
        <h3 className="empty-state__title">No portfolio history yet</h3>
        <p className="empty-state__body">
          The value of each completed run is recorded when it finishes. Run a
          simulation to start the portfolio&apos;s history.
        </p>
      </div>
    );
  }

  return (
    <section
      className="panel performance"
      aria-labelledby="performance-title"
      data-testid="portfolio-performance"
    >
      <div>
        <h3 className="performance__title" id="performance-title">
          Portfolio performance
        </h3>
        <p className="performance__description">
          Values and prices as recorded with each snapshot, not recalculated. A
          run counts from its first snapshot, so the total steps up when a run
          is added.
        </p>
      </div>
      {performance.kind === "unvalued-snapshot" ? (
        <p className="performance__notice" role="status">
          The history cannot be shown in {quoteAsset} and USD: the snapshot of
          run {performance.runId} at {performance.timestamp} has no usable{" "}
          {quoteAsset} price.
        </p>
      ) : (
        <>
          <div className="performance__charts">
            <UnitChart
              unit={quoteAsset}
              tone="quote"
              points={performance.points}
              read={(point) => point.quoteValue}
              activeIndex={activeIndex}
              onActiveIndexChange={setActiveIndex}
            />
            <UnitChart
              unit="USD"
              tone="usd"
              points={performance.points}
              read={(point) => point.usdValue}
              activeIndex={activeIndex}
              onActiveIndexChange={setActiveIndex}
            />
          </div>
          <details className="performance__data">
            <summary>Show data table</summary>
            <table>
              <caption>Portfolio net worth at each recorded snapshot</caption>
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">{quoteAsset}</th>
                  <th scope="col">USD</th>
                  <th scope="col">Runs</th>
                </tr>
              </thead>
              <tbody>
                {performance.points.map((point) => (
                  <tr key={point.timestampMs}>
                    <th scope="row">{formatInstant(point.timestampMs)}</th>
                    <td>{formatDecimal(point.quoteValue.toString())}</td>
                    <td>{formatDecimal(point.usdValue.toString())}</td>
                    <td>{point.runCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </section>
  );
}
