import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  FixedPointDecimal,
  STRATEGY_ENGINE,
  buildRegimeScenario,
} from "@meridian/strategies";
import type { BacktestSnapshot } from "@meridian/strategies";
import App from "../App";
import { createRunRecord, saveRunHistory } from "../lib/run-history";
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
    },
  };
}

function change(testId: string, value: string) {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
}

function submit() {
  fireEvent.click(screen.getByTestId("run-scenario"));
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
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
});

describe("Form state persistence and rerun", () => {
  it("an edit survives a switch to History and back", async () => {
    render(<App />);

    change("input-startingCapital", "5000");
    fireEvent.click(screen.getByTestId("nav-history"));
    expect(screen.getByTestId("view-history")).toBeTruthy();

    fireEvent.click(screen.getByTestId("nav-single-run"));
    expect(screen.getByTestId("input-startingCapital").getAttribute("value")).toBe("5000");
  });

  it("rerun on a history row fills every form field to match that run", async () => {
    const run = makeRun("110");
    const record = createRunRecord(run, new Date("2026-01-01T00:00:00Z"));
    saveRunHistory([record]);

    render(<App />);
    fireEvent.click(screen.getByTestId("nav-history"));
    fireEvent.click(screen.getByTestId(`rerun-${record.id}`));

    expect(screen.getByTestId("view-single-run")).toBeTruthy();
    expect(screen.getByTestId("input-regime").getAttribute("value")).toBe("trending");
    expect(screen.getByTestId("input-strategyId").getAttribute("value")).toBe("buy-and-hold");
    expect(screen.getByTestId("input-startingCapital").getAttribute("value")).toBe("100");
    expect(screen.getByTestId("input-seed").getAttribute("value")).toBe(record.scenario.seed);
  });

  it("rerun on the run summary fills the form and switches to single-run", async () => {
    render(<App />);
    submit();
    await screen.findByTestId("run-summary");

    fireEvent.click(screen.getByTestId("rerun-summary"));

    expect(screen.getByTestId("view-single-run")).toBeTruthy();
    expect(screen.getByTestId("input-regime").getAttribute("value")).toBe("trending");
    expect(screen.getByTestId("input-strategyId").getAttribute("value")).toBe("buy-and-hold");
  });

  it("running with an unchanged rerun form reproduces identical finalValue", async () => {
    const run = makeRun("110");
    const record = createRunRecord(run, new Date("2026-01-01T00:00:00Z"));
    saveRunHistory([record]);

    render(<App />);
    fireEvent.click(screen.getByTestId("nav-history"));
    fireEvent.click(screen.getByTestId(`rerun-${record.id}`));

    submit();
    await screen.findByTestId("run-summary");

    const finalValue = screen.getByTestId("summary-final-value").textContent;
    expect(finalValue).toBe("110.00");
  });
});

describe("URL state and hash navigation", () => {
  it("navigating between views updates the URL hash", () => {
    render(<App />);
    expect(window.location.hash).toBe("#/view/single-run");

    fireEvent.click(screen.getByTestId("nav-history"));
    expect(window.location.hash).toBe("#/view/history");

    fireEvent.click(screen.getByTestId("nav-comparison"));
    expect(window.location.hash).toBe("#/view/comparison");

    fireEvent.click(screen.getByTestId("nav-single-run"));
    expect(window.location.hash).toMatch(/^#\/view\/single-run\?s=/);
  });

  it("hashchange event triggers view and form update", () => {
    render(<App />);
    expect(screen.getByTestId("view-single-run")).toBeTruthy();

    // Simulate hashchange to history view
    window.location.hash = "#/view/history";
    fireEvent(window, new HashChangeEvent("hashchange"));

    expect(screen.getByTestId("view-history")).toBeTruthy();

    // Simulate hashchange back to single-run with form data
    const formHash = "#/view/single-run?s=" + btoa(JSON.stringify({ startingCapital: "8888" })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
    window.location.hash = formHash;
    fireEvent(window, new HashChangeEvent("hashchange"));

    expect(screen.getByTestId("view-single-run")).toBeTruthy();
    expect(screen.getByTestId("input-startingCapital").getAttribute("value")).toBe("8888");
  });

  it("a copied link opened in a fresh tab restores the form", () => {
    render(<App />);
    change("input-startingCapital", "7500");
    change("input-seed", "custom-seed-123");

    const hash = window.location.hash;
    expect(hash).toContain("single-run");
    expect(hash).toContain("s=");

    // Simulate fresh tab by re-rendering with the same hash
    const { unmount } = render(<App />);
    unmount();

    // Set the hash before rendering (jsdom allows this)
    window.location.hash = hash;

    render(<App />);
    expect(screen.getByTestId("input-startingCapital").getAttribute("value")).toBe("7500");
    expect(screen.getByTestId("input-seed").getAttribute("value")).toBe("custom-seed-123");
  });

  it("a corrupted hash shows a notice and the default form", () => {
    const badHash = "#/view/single-run?s=corrupted!!!";
    window.location.hash = badHash;

    render(<App />);

    expect(screen.getByTestId("url-fallback-notice")).toBeTruthy();
    expect(screen.getByTestId("url-fallback-notice").textContent).toContain(
      "Invalid link"
    );
    expect(screen.getByTestId("input-startingCapital").getAttribute("value")).toBe("10000"); // default
  });
});

describe("Copy link button", () => {
  it("copies the current URL with form state to clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", {
      clipboard: { writeText },
    });

    render(<App />);
    change("input-startingCapital", "9999");

    fireEvent.click(screen.getByTestId("copy-link"));

    expect(writeText).toHaveBeenCalled();
    const copiedUrl = writeText.mock.calls[0]?.[0] ?? "";
    expect(copiedUrl).toContain("single-run");
    expect(copiedUrl).toContain("s=");
  });
});
