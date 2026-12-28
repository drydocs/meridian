import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { PortfolioPerformancePanel } from "./PortfolioPerformancePanel";
import type { ValuationSnapshot } from "../lib/portfolio-performance";

const snapshot = (
  runId: string,
  day: string,
  xlm: string,
  usd: string
): ValuationSnapshot =>
  Object.freeze({
    runId,
    timestamp: `2026-01-${day}T00:00:00Z`,
    values: Object.freeze({ XLM: xlm, USD: usd }),
    prices: Object.freeze({ XLM: "0.25" }),
  });

const renderPanel = (snapshots: readonly ValuationSnapshot[]) =>
  render(<PortfolioPerformancePanel snapshots={snapshots} quoteAsset="XLM" />);

/** Table body as text, which is also the chart's full text alternative. */
const tableRows = () =>
  within(screen.getByRole("table", { hidden: true }))
    .getAllByRole("row", { hidden: true })
    .slice(1)
    .map((row) => Array.from(row.children, (cell) => cell.textContent));

describe("PortfolioPerformancePanel", () => {
  it("shows an empty state for a portfolio with no snapshots", () => {
    renderPanel([]);
    expect(screen.getByTestId("empty-performance").textContent).toContain(
      "No portfolio history yet"
    );
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("charts a single run in both units with a text alternative", () => {
    renderPanel([
      snapshot("a", "01", "1000", "250"),
      snapshot("a", "02", "900", "300"),
      snapshot("a", "03", "1100", "220"),
    ]);

    const labels = screen
      .getAllByRole("img")
      .map((chart) => chart.getAttribute("aria-label"));
    expect(labels).toEqual([
      "Net worth in XLM, 3 points: 1,000 XLM at 2026-01-01 00:00 UTC to 1,100 XLM at 2026-01-03 00:00 UTC. Lowest 900 XLM, highest 1,100 XLM.",
      "Net worth in USD, 3 points: 250 USD at 2026-01-01 00:00 UTC to 220 USD at 2026-01-03 00:00 UTC. Lowest 220 USD, highest 300 USD.",
    ]);
  });

  it("combines several runs in time order without changing the snapshots", () => {
    // Frozen, so writing to a snapshot or sorting the list in place throws.
    const snapshots = Object.freeze([
      snapshot("b", "02", "50", "10"),
      snapshot("a", "03", "90", "18"),
      snapshot("a", "01", "100", "25"),
    ]);
    const before = JSON.stringify(snapshots);
    renderPanel(snapshots);

    expect(tableRows()).toEqual([
      ["2026-01-01 00:00 UTC", "100", "25", "1"],
      ["2026-01-02 00:00 UTC", "150", "35", "2"],
      ["2026-01-03 00:00 UTC", "140", "28", "2"],
    ]);
    expect(JSON.stringify(snapshots)).toBe(before);
  });

  it("draws the line left to right", () => {
    renderPanel([
      snapshot("a", "03", "120", "30"),
      snapshot("a", "01", "100", "25"),
      snapshot("a", "02", "110", "27"),
    ]);
    const path = screen
      .getByTestId("performance-chart-quote")
      .querySelector("path")!
      .getAttribute("d")!;
    const xs = Array.from(path.matchAll(/[MH]([\d.]+)/g), (m) => Number(m[1]));
    expect(xs).toEqual([72, 270, 468]);
  });

  it("labels the time axis with dates, or times within one day", () => {
    const { rerender } = renderPanel([
      snapshot("a", "01", "100", "25"),
      snapshot("a", "02", "110", "27"),
    ]);
    const axis = () =>
      screen.getByTestId("performance-chart-quote").textContent;
    expect(axis()).toContain("2026-01-012026-01-02");

    const morning = snapshot("a", "01", "100", "25");
    rerender(
      <PortfolioPerformancePanel
        snapshots={[morning, { ...morning, timestamp: "2026-01-01T09:30:00Z" }]}
        quoteAsset="XLM"
      />
    );
    expect(axis()).toContain("00:00 UTC09:30 UTC");
  });

  it("describes a single snapshot", () => {
    renderPanel([snapshot("a", "01", "100", "25")]);
    expect(
      screen.getByTestId("performance-chart-quote").getAttribute("aria-label")
    ).toBe(
      "Net worth in XLM: 100 XLM at 2026-01-01 00:00 UTC, the only recorded snapshot."
    );
  });

  it("shows the nearest point in both charts on hover", () => {
    renderPanel([
      snapshot("a", "01", "100", "25"),
      snapshot("a", "02", "110", "20"),
    ]);
    const chart = screen.getByTestId("performance-chart-quote");
    chart.getBoundingClientRect = () => new DOMRect(0, 0, 480, 220);

    fireEvent.pointerMove(chart, { clientX: 70 });
    expect(screen.getByTestId("performance-tooltip-quote").textContent).toBe(
      "100 XLM2026-01-01 00:00 UTC1 run"
    );
    expect(screen.getByTestId("performance-tooltip-usd").textContent).toContain(
      "25 USD"
    );

    fireEvent.pointerMove(chart, { clientX: 400 });
    expect(
      screen.getByTestId("performance-tooltip-quote").textContent
    ).toContain("110 XLM");

    fireEvent.pointerLeave(chart);
    expect(screen.queryByTestId("performance-tooltip-quote")).toBeNull();
  });

  it("explains a snapshot that cannot be valued instead of dropping it", () => {
    renderPanel([
      {
        runId: "run-7",
        timestamp: "2026-01-01T00:00:00Z",
        values: { USD: "100" },
        prices: {},
      },
    ]);
    expect(screen.getByRole("status").textContent).toContain("run-7");
    expect(screen.queryByRole("img")).toBeNull();
  });
});
