import { cloneElement } from "react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FixedPointDecimal } from "@meridian/strategies";
import { RunChartsPanel } from "./RunCharts";
import type { ChartSnapshot } from "../lib/run-charts";

// jsdom has no layout, so the responsive container never gets a size and the
// charts stay blank. A fixed size lets the real axes, areas and tooltips draw.
vi.mock("recharts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("recharts")>()),
  ResponsiveContainer: ({
    children,
  }: {
    children: ReactElement<{ width: number; height: number }>;
  }) => cloneElement(children, { width: 600, height: 300 }),
}));

function snap(day: number, cash: string, value: string): ChartSnapshot {
  return {
    timestamp: Date.UTC(2026, 0, day),
    cash: FixedPointDecimal.fromString(cash),
    value: FixedPointDecimal.fromString(value),
  };
}

const snapshots = [
  snap(1, "1000", "1000"),
  snap(2, "400", "1200"),
  snap(3, "400", "900"),
];

function renderPanel() {
  render(
    <RunChartsPanel
      snapshots={snapshots}
      initialCash={FixedPointDecimal.fromString("1000")}
    />
  );
}

function ticks(chart: string): string[] {
  return Array.from(
    screen
      .getByTestId(`${chart}-canvas`)
      .querySelectorAll(".recharts-cartesian-axis-tick-value"),
    (node) => node.textContent ?? ""
  );
}

/** Moves the pointer to the right edge, over the last snapshot. */
async function tooltipAtLastPoint(chart: string): Promise<string> {
  const canvas = screen.getByTestId(`${chart}-canvas`);
  fireEvent.mouseMove(canvas.querySelector(".recharts-wrapper")!, {
    clientX: 590,
    clientY: 100,
  });
  return waitFor(() => {
    const tooltip = canvas.querySelector(".recharts-tooltip-wrapper");
    expect(tooltip?.textContent).toContain("Jan 3");
    return tooltip!.textContent!;
  });
}

describe("RunChartsPanel drawn series", () => {
  it("labels each axis in the units of its series", () => {
    renderPanel();

    for (const chart of [
      "chart-portfolio-value",
      "chart-cumulative-pnl",
      "chart-cash-position",
      "chart-drawdown",
    ]) {
      expect(ticks(chart)).toContain("Jan 1");
    }
    expect(ticks("chart-portfolio-value")).toContain("1,200");
    expect(ticks("chart-cumulative-pnl")).toContain("+200");
    expect(ticks("chart-cash-position")).toContain("1,200");
    expect(ticks("chart-drawdown")).toContain("-25.0%");
  });

  it("reports the portfolio value of the hovered snapshot", async () => {
    renderPanel();

    const text = await tooltipAtLastPoint("chart-portfolio-value");
    expect(text).toContain("Portfolio value");
    expect(text).toContain("900.00");
  });

  it("reports a loss against starting capital as negative PnL", async () => {
    renderPanel();

    const text = await tooltipAtLastPoint("chart-cumulative-pnl");
    expect(text).toContain("Cumulative PnL");
    expect(text).toContain("-100.00");
  });

  it("splits the hovered value into cash and position value", async () => {
    renderPanel();

    const text = await tooltipAtLastPoint("chart-cash-position");
    expect(text).toMatch(/Cash\D*400\.00/);
    expect(text).toMatch(/Position value\D*500\.00/);
  });

  it("measures drawdown from the highest prior value", async () => {
    renderPanel();

    const text = await tooltipAtLastPoint("chart-drawdown");
    expect(text).toContain("Drawdown");
    expect(text).toContain("-25.00%");
  });
});
