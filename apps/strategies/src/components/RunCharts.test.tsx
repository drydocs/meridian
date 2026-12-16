import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { FixedPointDecimal } from "@meridian/strategies";
import { RunChartsPanel } from "./RunCharts";
import type { ChartSnapshot } from "../lib/run-charts";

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

describe("RunChartsPanel", () => {
  it("renders the shared empty state when there are no snapshots", () => {
    render(<RunChartsPanel snapshots={[]} />);

    const empty = screen.getByTestId("run-charts-empty");
    expect(empty.textContent).toContain("no snapshots");
    expect(screen.queryByTestId("chart-portfolio-value")).toBeNull();
    expect(screen.queryByTestId("chart-cumulative-pnl")).toBeNull();
    expect(screen.queryByTestId("chart-cash-position")).toBeNull();
    expect(screen.queryByTestId("chart-drawdown")).toBeNull();
  });

  it("renders the shared empty state for a single-point run", () => {
    render(
      <RunChartsPanel
        snapshots={[snap(Date.UTC(2026, 0, 1), "1000", "1000")]}
        initialCash={FixedPointDecimal.fromString("1000")}
      />
    );

    const empty = screen.getByTestId("run-charts-empty");
    expect(empty.textContent).toContain("only one snapshot");
    expect(screen.queryByTestId("chart-portfolio-value")).toBeNull();
  });

  it("renders value, PnL, cash and position, and drawdown charts for a multi-point run", () => {
    const snapshots = [
      snap(Date.UTC(2026, 0, 1), "1000", "1000"),
      snap(Date.UTC(2026, 0, 2), "400", "1100"),
      snap(Date.UTC(2026, 0, 3), "400", "1050"),
    ];

    render(
      <RunChartsPanel
        snapshots={snapshots}
        initialCash={FixedPointDecimal.fromString("1000")}
      />
    );

    expect(screen.queryByTestId("run-charts-empty")).toBeNull();
    expect(screen.getByTestId("chart-portfolio-value-canvas")).toBeTruthy();
    expect(screen.getByTestId("chart-cumulative-pnl-canvas")).toBeTruthy();
    expect(screen.getByTestId("chart-cash-position-canvas")).toBeTruthy();
    expect(screen.getByTestId("chart-drawdown-canvas")).toBeTruthy();
    expect(screen.getByTestId("run-charts-panel").textContent).toContain(
      "3 snapshots"
    );
  });

  it("updates when a different run is opened", () => {
    const runA = [
      snap(Date.UTC(2026, 0, 1), "1000", "1000"),
      snap(Date.UTC(2026, 0, 2), "500", "1200"),
    ];
    const runB = [snap(Date.UTC(2026, 1, 1), "500", "500")];

    const { rerender } = render(
      <RunChartsPanel
        snapshots={runA}
        initialCash={FixedPointDecimal.fromString("1000")}
      />
    );
    expect(screen.getByTestId("chart-portfolio-value-canvas")).toBeTruthy();

    rerender(
      <RunChartsPanel
        snapshots={runB}
        initialCash={FixedPointDecimal.fromString("500")}
      />
    );
    expect(screen.queryByTestId("chart-portfolio-value-canvas")).toBeNull();
    expect(screen.getByTestId("run-charts-empty")).toBeTruthy();
  });
});
