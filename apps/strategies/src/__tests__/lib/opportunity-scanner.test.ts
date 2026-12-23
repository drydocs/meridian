import { Decimal, MARKET_REGIMES } from "@meridian/strategies";
import { describe, expect, it } from "vitest";
import {
  buildOpportunityMatrix,
  filterOpportunityCells,
  formatOpportunityScore,
  rankOpportunityCells,
  runOpportunityScan,
} from "../../lib/opportunity-scanner";
import type {
  OpportunityCell,
  OpportunityScore,
} from "../../lib/opportunity-scanner";
import type { MetricResult } from "../../lib/risk-series";

function score(value: string): OpportunityScore {
  return { kind: "finite", value: Decimal.fromString(value) };
}

function metric(value: string): MetricResult {
  return { status: "ok", value: Decimal.fromString(value) };
}

function cell(overrides: Partial<OpportunityCell> = {}): OpportunityCell {
  return {
    regime: "trending",
    strategyId: "buy-and-hold",
    seed: "test",
    runLengthSteps: 24,
    score: score("1"),
    finalValue: Decimal.fromString("100"),
    pnl: Decimal.zero(),
    returnRate: Decimal.zero(),
    maxDrawdown: metric("0.1"),
    annualizedSharpe: metric("1"),
    valueAtRisk: metric("0.01"),
    fees: Decimal.zero(),
    ...overrides,
  };
}

describe("opportunity scanner model", () => {
  it("builds every supported strategy and regime combination with stable seeds", () => {
    const first = buildOpportunityMatrix("repeatable");
    const second = buildOpportunityMatrix("repeatable");

    expect(first).toEqual(second);
    expect(first).toHaveLength(MARKET_REGIMES.length * 2);
    expect(
      new Set(first.map(({ regime, strategyId }) => `${regime}:${strategyId}`))
        .size
    ).toBe(first.length);
    expect(first.map(({ regime }) => regime)).toEqual([
      "trending",
      "trending",
      "ranging",
      "ranging",
      "high-funding",
      "high-funding",
    ]);
    expect(() => buildOpportunityMatrix("")).toThrow(RangeError);
  });

  it("ranks by score, final value, strategy id, and regime", () => {
    const cells = [
      cell({ regime: "ranging", strategyId: "delta-neutral" }),
      cell({
        regime: "trending",
        strategyId: "a-strategy",
        score: score("2"),
        finalValue: Decimal.fromString("120"),
      }),
      cell({
        regime: "trending",
        strategyId: "buy-and-hold",
        score: score("2"),
        finalValue: Decimal.fromString("110"),
      }),
      cell({
        regime: "high-funding",
        strategyId: "buy-and-hold",
        score: score("2"),
        finalValue: Decimal.fromString("120"),
      }),
      cell({
        regime: "ranging",
        strategyId: "buy-and-hold",
        score: score("2"),
        finalValue: Decimal.fromString("120"),
      }),
      cell({
        regime: "trending",
        strategyId: "delta-neutral",
        score: { kind: "positive-infinity" },
      }),
      cell({
        regime: "high-funding",
        strategyId: "z-strategy",
        score: { kind: "negative-infinity" },
      }),
    ];

    expect(
      rankOpportunityCells(cells).map(
        ({ strategyId, regime }) => `${strategyId}:${regime}`
      )
    ).toEqual([
      "delta-neutral:trending",
      "a-strategy:trending",
      "buy-and-hold:high-funding",
      "buy-and-hold:ranging",
      "buy-and-hold:trending",
      "delta-neutral:ranging",
      "z-strategy:high-funding",
    ]);
    expect(cells[0]?.regime).toBe("ranging");
  });

  it("filters regimes, strategies, and minimum run lengths without mutating cells", () => {
    const cells = [
      cell({ regime: "trending", runLengthSteps: 24 }),
      cell({
        regime: "ranging",
        strategyId: "delta-neutral",
        runLengthSteps: 48,
      }),
      cell({
        regime: "high-funding",
        strategyId: "delta-neutral",
        runLengthSteps: 12,
      }),
    ];

    const result = filterOpportunityCells(cells, {
      regime: "ranging",
      strategyId: "delta-neutral",
      minimumRunLength: 24,
    });

    expect(result).toEqual([cells[1]]);
    expect(cells).toHaveLength(3);
    expect(
      filterOpportunityCells(cells, {
        regime: "all",
        strategyId: "all",
        minimumRunLength: 49,
      })
    ).toEqual([]);
  });

  it("supports an empty matrix and rejects invalid minimum lengths", () => {
    expect(
      filterOpportunityCells([], {
        regime: "all",
        strategyId: "all",
        minimumRunLength: 1,
      })
    ).toEqual([]);
    expect(() =>
      filterOpportunityCells([], {
        regime: "all",
        strategyId: "all",
        minimumRunLength: 0,
      })
    ).toThrow(RangeError);
    expect(() =>
      filterOpportunityCells([], {
        regime: "all",
        strategyId: "all",
        minimumRunLength: 1.5,
      })
    ).toThrow(RangeError);
  });

  it("formats finite and zero-drawdown scores", () => {
    expect(formatOpportunityScore(score("1.234"))).toBe("1.23");
    expect(formatOpportunityScore({ kind: "positive-infinity" })).toBe("+∞");
    expect(formatOpportunityScore({ kind: "negative-infinity" })).toBe("−∞");
  });

  it("runs a reproducible synthetic matrix with risk metrics for every cell", async () => {
    const first = await runOpportunityScan("repeatable-integration");
    const second = await runOpportunityScan("repeatable-integration");

    expect(first).toHaveLength(MARKET_REGIMES.length * 2);
    expect(
      first.map((item) => ({
        regime: item.regime,
        strategyId: item.strategyId,
        seed: item.seed,
        finalValue: item.finalValue.toString(),
        score:
          item.score.kind === "finite"
            ? item.score.value.toString()
            : item.score.kind,
      }))
    ).toEqual(
      second.map((item) => ({
        regime: item.regime,
        strategyId: item.strategyId,
        seed: item.seed,
        finalValue: item.finalValue.toString(),
        score:
          item.score.kind === "finite"
            ? item.score.value.toString()
            : item.score.kind,
      }))
    );
    expect(first.every((item) => item.runLengthSteps === 24)).toBe(true);
    expect(first.every((item) => item.maxDrawdown.status === "ok")).toBe(true);
  });
});
