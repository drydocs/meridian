import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { FixedPointDecimal, buildRegimeScenario } from "@meridian/strategies";
import type { BacktestSnapshot } from "@meridian/strategies";
import { RiskMetricsPanel } from "../../components/RiskMetricsPanel";
import { createRunRecord } from "../../lib/run-history";
import type { RunRecord } from "../../lib/run-history";
import { ComparisonView } from "../../views/ComparisonView";

function makeRecord(
  values: readonly string[],
  params: Record<string, string> = {}
): RunRecord {
  const zero = FixedPointDecimal.fromString("0");
  const snapshots = values.map((value, index): BacktestSnapshot => {
    const decimal = FixedPointDecimal.fromString(value);
    return {
      index,
      timestamp: Date.UTC(2025, 0, 1 + index),
      cash: decimal,
      positions: [],
      value: decimal,
    };
  });
  const finalValue = snapshots[snapshots.length - 1]?.value ?? zero;
  const scenario = buildRegimeScenario("trending");
  return createRunRecord({
    scenario: {
      ...scenario,
      strategy: { id: "buy-and-hold", version: "1.0.0", params },
    },
    market: {
      regime: "trending",
      startPrice: "1",
      drift: "0",
      volatility: "0",
      cashRateAnnual: "0.05",
    },
    result: {
      strategyName: "buy-and-hold",
      // Differs from the first snapshot, as it does after opening costs. The
      // views would disagree if either one measured from the starting cash.
      initialCash: FixedPointDecimal.fromString("200"),
      snapshots,
      finalValue,
      strategyEquity: finalValue,
      totalInterest: zero,
      totalFunding: zero,
      totalFees: zero,
      carriedForwardPriceLookups: 0,
    },
  });
}

describe("ComparisonView", () => {
  it("shows the same drawdown, VaR and Sharpe as the risk panel", () => {
    const record = makeRecord(["100", "110", "99", "108.9", "119.79"]);
    render(
      <>
        <RiskMetricsPanel riskMetrics={record.riskMetrics} />
        <ComparisonView records={[record]} />
      </>
    );

    expect(screen.getByTestId("comparison-max-drawdown").textContent).toBe(
      "10.00%"
    );
    for (const id of ["max-drawdown", "sharpe", "var"]) {
      expect(screen.getByTestId(`comparison-${id}`).textContent).toBe(
        screen.getByTestId(`risk-metric-${id}-value`).textContent
      );
    }
  });

  it("says when a run has too little data for a metric", () => {
    render(<ComparisonView records={[makeRecord(["100", "90"])]} />);

    expect(screen.getByTestId("comparison-max-drawdown").textContent).toBe(
      "10.00%"
    );
    expect(screen.getByTestId("comparison-sharpe").textContent).toBe(
      "Not enough data"
    );
    expect(screen.getByTestId("comparison-var").textContent).toBe(
      "Not enough data"
    );
  });

  it("says when a run's risk metrics cannot be computed", () => {
    render(<ComparisonView records={[makeRecord(["100", "0", "5"])]} />);

    expect(screen.getByTestId("comparison-risk-invalid").textContent).toBe(
      "Not available"
    );
  });

  it("labels two runs of one strategy by version and parameters", () => {
    render(
      <ComparisonView
        records={[
          makeRecord(["100", "110"], { asset: "XLM", allocation: "0.5" }),
          makeRecord(["100", "120"]),
        ]}
      />
    );

    const cards = screen.getAllByRole("article");
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(
        within(card).getByRole("heading", { name: "buy-and-hold@1.0.0" })
      ).toBeTruthy();
    }
    expect(
      screen.getAllByTestId("comparison-params").map((p) => p.textContent)
    ).toEqual(["asset: XLM, allocation: 0.5", "Default parameters"]);
  });
});
