import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  FixedPointDecimal,
  STRATEGY_ENGINE,
  buildRegimeScenario,
} from "@meridian/strategies";
import type { BacktestSnapshot } from "@meridian/strategies";
import App from "../App";
import {
  RUN_HISTORY_STORAGE_KEY,
  createRunRecord,
  deleteRunHistoryRecord,
  saveRunHistory,
} from "../lib/run-history";
import type { ScenarioRun } from "../lib/scenario-run";

function makeRun(value: string): ScenarioRun {
  const decimal = FixedPointDecimal.fromString(value);
  const initialCash = FixedPointDecimal.fromString("100");
  const snapshots: BacktestSnapshot[] = [
    {
      index: 0,
      timestamp: Date.UTC(2025, 0, 1),
      cash: initialCash,
      positions: [],
      value: initialCash,
    },
    {
      index: 1,
      timestamp: Date.UTC(2025, 0, 2),
      cash: decimal,
      positions: [],
      value: decimal,
    },
  ];
  return {
    scenario: buildRegimeScenario("trending"),
    market: {
      regime: "trending",
      startPrice: "1",
      drift: "0",
      volatility: "0",
      cashRateAnnual: "0.05",
    },
    result: {
      strategyName: "buy-and-hold",
      initialCash,
      snapshots,
      finalValue: decimal,
      strategyEquity: decimal,
      totalInterest: FixedPointDecimal.fromString("0"),
      totalFunding: FixedPointDecimal.fromString("0"),
      totalFees: FixedPointDecimal.fromString("0"),
      carriedForwardPriceLookups: 0,
    },
  };
}

beforeEach(() => {
  localStorage.clear();
});

describe("App shell", () => {
  it("renders the header and engine version", () => {
    render(<App />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Strategy simulations" })
    ).toBeTruthy();
    expect(screen.getByTestId("engine-version").textContent).toContain(
      `${STRATEGY_ENGINE.name} v${STRATEGY_ENGINE.version}`
    );
  });

  it("shows the simulation-only notice", () => {
    render(<App />);
    const notice = screen.getByTestId("simulation-notice");
    expect(notice.textContent).toContain("Simulation only");
    expect(notice.textContent).toMatch(/cannot sign or submit a transaction/);
  });

  it("starts on Single Run with that tab marked current", () => {
    render(<App />);
    expect(screen.getByTestId("view-single-run")).toBeTruthy();
    expect(
      screen.getByTestId("nav-single-run").getAttribute("aria-current")
    ).toBe("page");
    expect(screen.getByTestId("nav-history").hasAttribute("aria-current")).toBe(
      false
    );
  });

  it("navigates between all views", () => {
    render(<App />);
    fireEvent.click(screen.getByTestId("nav-history"));
    expect(screen.getByTestId("view-history")).toBeTruthy();
    expect(screen.queryByTestId("view-single-run")).toBeNull();
    expect(screen.getByTestId("nav-history").getAttribute("aria-current")).toBe(
      "page"
    );

    fireEvent.click(screen.getByTestId("nav-comparison"));
    expect(screen.getByTestId("view-comparison")).toBeTruthy();
    expect(screen.queryByTestId("view-history")).toBeNull();

    fireEvent.click(screen.getByTestId("nav-single-run"));
    expect(screen.getByTestId("view-single-run")).toBeTruthy();
  });

  it("exposes a labelled navigation landmark with four tabs", () => {
    render(<App />);
    const nav = screen.getByRole("navigation", { name: "Strategy views" });
    expect(nav.querySelectorAll("button")).toHaveLength(4);
    expect(screen.getByTestId("nav-opportunity-scanner").textContent).toBe(
      "Opportunity Scanner"
    );
  });

  it("deletes a saved run and then clears the remaining history", () => {
    const run = makeRun("110");
    const first = createRunRecord(run, new Date("2026-01-01T00:00:00Z"));
    const second = createRunRecord(run, new Date("2026-01-02T00:00:00Z"));
    saveRunHistory([first, second]);

    render(<App />);
    fireEvent.click(screen.getByTestId("nav-history"));
    expect(screen.getAllByTestId("history-run")).toHaveLength(2);

    fireEvent.click(screen.getByTestId(`delete-run-${first.id}`));
    expect(screen.getAllByTestId("history-run")).toHaveLength(1);

    fireEvent.click(screen.getByTestId("clear-history"));
    expect(screen.getByTestId("empty-history")).toBeTruthy();
  });

  it("opens a saved run and toggles comparison selection", () => {
    const run = makeRun("110");
    const record = createRunRecord(run, new Date("2026-01-01T00:00:00Z"));
    saveRunHistory([record]);

    render(<App />);
    fireEvent.click(screen.getByTestId("nav-history"));
    fireEvent.click(screen.getByTestId(`compare-run-${record.id}`));
    fireEvent.click(screen.getByTestId("nav-comparison"));
    expect(screen.getByTestId("view-comparison")).toBeTruthy();

    fireEvent.click(screen.getByTestId("nav-history"));
    fireEvent.click(screen.getByTestId(`open-run-${record.id}`));
    expect(screen.getByTestId("view-single-run")).toBeTruthy();
  });

  it("prunes selectedRunIds when a record is deleted in another tab", () => {
    const run = makeRun("110");
    const first = createRunRecord(run, new Date("2026-01-01T00:00:00Z"));
    const second = createRunRecord(run, new Date("2026-01-02T00:00:00Z"));
    saveRunHistory([first, second]);

    render(<App />);
    fireEvent.click(screen.getByTestId("nav-history"));
    fireEvent.click(screen.getByTestId(`compare-run-${first.id}`));
    fireEvent.click(screen.getByTestId(`compare-run-${second.id}`));

    expect(
      (screen.getByTestId(`compare-run-${first.id}`) as HTMLInputElement)
        .checked
    ).toBe(true);
    expect(
      (screen.getByTestId(`compare-run-${second.id}`) as HTMLInputElement)
        .checked
    ).toBe(true);

    // Simulate another tab deleting `first` and broadcasting a storage event.
    deleteRunHistoryRecord([first, second], first.id);
    fireEvent(
      window,
      new StorageEvent("storage", {
        key: RUN_HISTORY_STORAGE_KEY,
        newValue: localStorage.getItem(RUN_HISTORY_STORAGE_KEY),
      })
    );

    expect(screen.queryByTestId(`compare-run-${first.id}`)).toBeNull();
    expect(
      (screen.getByTestId(`compare-run-${second.id}`) as HTMLInputElement)
        .checked
    ).toBe(true);
  });
});
