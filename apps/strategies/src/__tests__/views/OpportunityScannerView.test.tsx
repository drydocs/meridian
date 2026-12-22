import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Decimal } from "@meridian/strategies";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as opportunityScanner from "../../lib/opportunity-scanner";
import type { OpportunityCell } from "../../lib/opportunity-scanner";
import App from "../../App";
import { OpportunityScannerView } from "../../views/OpportunityScannerView";

afterEach(() => {
  vi.restoreAllMocks();
});

function cellWithUnavailableMetrics(): OpportunityCell {
  const unavailable = {
    status: "insufficient" as const,
    reason: "too-few-returns" as const,
  };
  return {
    regime: "trending",
    strategyId: "buy-and-hold",
    seed: "test",
    runLengthSteps: 8,
    score: { kind: "negative-infinity" },
    finalValue: Decimal.fromString("90"),
    pnl: Decimal.fromString("-10"),
    returnRate: Decimal.fromString("-0.1"),
    maxDrawdown: unavailable,
    annualizedSharpe: unavailable,
    valueAtRisk: unavailable,
    fees: Decimal.zero(),
  };
}

describe("OpportunityScannerView", () => {
  it("renders a ranked matrix and applies filters without rerunning it", async () => {
    render(<OpportunityScannerView />);

    expect(screen.getByTestId("empty-scanner").textContent).toContain(
      "Ready to scan"
    );
    fireEvent.click(screen.getByTestId("run-opportunity-scan"));
    expect(
      (screen.getByTestId("run-opportunity-scan") as HTMLButtonElement).disabled
    ).toBe(true);

    const results = await screen.findByTestId("scanner-results");
    expect(within(results).getAllByTestId("scanner-result-row")).toHaveLength(
      6
    );
    for (const heading of [
      "Score",
      "Final value",
      "PnL",
      "Return",
      "Max drawdown",
      "Annualized Sharpe",
      "VaR (95%)",
      "Fees",
    ]) {
      expect(within(results).getByText(heading)).toBeTruthy();
    }

    fireEvent.change(screen.getByTestId("scanner-filter-regime"), {
      target: { value: "trending" },
    });
    fireEvent.change(screen.getByTestId("scanner-filter-strategy"), {
      target: { value: "buy-and-hold" },
    });
    expect(within(results).getAllByTestId("scanner-result-row")).toHaveLength(
      1
    );

    fireEvent.change(screen.getByTestId("scanner-filter-minimum-length"), {
      target: { value: "25" },
    });
    await waitFor(() => {
      expect(screen.getByTestId("empty-scanner").textContent).toContain(
        "No results match these filters"
      );
    });
  });

  it("adds the scanner as a fourth app navigation view", () => {
    render(<App />);

    fireEvent.click(screen.getByTestId("nav-opportunity-scanner"));

    expect(screen.getByTestId("view-opportunity-scanner")).toBeTruthy();
  });

  it("explains invalid minimum run lengths", () => {
    render(<OpportunityScannerView />);
    const minimumLength = screen.getByTestId("scanner-filter-minimum-length");

    fireEvent.change(minimumLength, { target: { value: "1.5" } });
    expect(minimumLength.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toContain(
      "positive whole number"
    );

    fireEvent.change(minimumLength, { target: { value: "0" } });
    expect(minimumLength.getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(minimumLength, { target: { value: "1" } });
    expect(minimumLength.getAttribute("aria-invalid")).toBe("false");
  });

  it.each([
    {
      failure: new Error("scanner unavailable"),
      message: "scanner unavailable",
    },
    { failure: "unexpected failure", message: "unexpected failure" },
  ])("shows scan failures as readable errors", async ({ failure, message }) => {
    vi.spyOn(opportunityScanner, "runOpportunityScan").mockRejectedValueOnce(
      failure
    );
    render(<OpportunityScannerView />);

    fireEvent.click(screen.getByTestId("run-opportunity-scan"));

    expect((await screen.findByTestId("scan-error")).textContent).toContain(
      message
    );
    expect(
      (screen.getByTestId("run-opportunity-scan") as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("shows an empty state when a scan returns no cells", async () => {
    vi.spyOn(opportunityScanner, "runOpportunityScan").mockResolvedValueOnce(
      []
    );
    render(<OpportunityScannerView />);

    fireEvent.click(screen.getByTestId("run-opportunity-scan"));

    expect(await screen.findByText("No scan results")).toBeTruthy();
  });

  it("renders unavailable metrics and negative-infinity scores", async () => {
    vi.spyOn(opportunityScanner, "runOpportunityScan").mockResolvedValueOnce([
      cellWithUnavailableMetrics(),
    ]);
    render(<OpportunityScannerView />);

    fireEvent.click(screen.getByTestId("run-opportunity-scan"));

    const results = await screen.findByTestId("scanner-results");
    expect(within(results).getByText("−∞")).toBeTruthy();
    expect(within(results).getAllByText("Not available")).toHaveLength(3);
    expect(within(results).getAllByTitle("too-few-returns")).toHaveLength(3);
  });
});
