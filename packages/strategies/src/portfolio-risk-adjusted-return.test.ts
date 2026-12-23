import { describe, expect, it } from "vitest";
import { Decimal } from "./decimal";
import {
  MIN_PORTFOLIO_RETURN_OBSERVATIONS,
  PortfolioRiskAdjustedReturnError,
  portfolioRiskAdjustedReturn,
} from "./portfolio-risk-adjusted-return";
import { sharpeRatio } from "./risk-metrics";

const SCALE = 18;

function series(...values: string[]): Decimal[] {
  return values.map((value) => Decimal.fromString(value, SCALE));
}

describe("portfolioRiskAdjustedReturn", () => {
  it("returns the risk-adjusted figure for a portfolio return series", () => {
    // Same hand-worked series as the sharpeRatio golden test: mean 0.025,
    // population variance 0.00276, ratio 0.475867 at 6dp.
    const ratio = portfolioRiskAdjustedReturn(
      series("0.10", "-0.045", "0.06", "-0.02", "0.03")
    );

    expect(ratio.toFixed(6)).toBe("0.475867");
  });

  it("matches the per-run definition for a single-run portfolio", () => {
    // A portfolio holding one run must report exactly that run's Sharpe
    // ratio, with and without a configured risk-free rate.
    const returns = series("0.04", "-0.01", "0.025", "0.005", "-0.02", "0.03");
    const riskFree = Decimal.fromString("0.001", SCALE);

    expect(portfolioRiskAdjustedReturn(returns).toString()).toBe(
      sharpeRatio(returns).toString()
    );
    expect(
      portfolioRiskAdjustedReturn(returns, {
        riskFreePerPeriod: riskFree,
      }).toString()
    ).toBe(sharpeRatio(returns, riskFree).toString());
    expect(
      portfolioRiskAdjustedReturn(returns, {
        varianceMode: "sample",
      }).toString()
    ).toBe(sharpeRatio(returns, Decimal.zero(), "sample").toString());
  });

  it("subtracts the configured risk-free rate from the mean return", () => {
    // Symmetric series: mean 0, stdev 0.05. Risk-free 0.01 gives -0.2,
    // the same golden value as the per-run sharpeRatio test.
    const ratio = portfolioRiskAdjustedReturn(
      series("-0.05", "0.05", "-0.05", "0.05"),
      { riskFreePerPeriod: Decimal.fromString("0.01", SCALE) }
    );

    expect(ratio.toString()).toBe("-0.200000000000000000");
  });

  it("ranks a steadier portfolio above a volatile one at the same return", () => {
    // Both series average 0.02 per period; only the dispersion differs.
    const steady = portfolioRiskAdjustedReturn(
      series("0.015", "0.025", "0.015", "0.025")
    );
    const volatile = portfolioRiskAdjustedReturn(
      series("-0.08", "0.12", "-0.08", "0.12")
    );

    expect(steady.toString()).toBe("4.000000000000000000");
    expect(volatile.toString()).toBe("0.200000000000000000");
  });

  it("throws a typed error below the minimum observation count", () => {
    expect(MIN_PORTFOLIO_RETURN_OBSERVATIONS).toBe(2);

    for (const returns of [series(), series("0.05")]) {
      try {
        portfolioRiskAdjustedReturn(returns);
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(PortfolioRiskAdjustedReturnError);
        expect((error as PortfolioRiskAdjustedReturnError).code).toBe(
          "insufficient-observations"
        );
      }
    }
  });

  it("honours a stricter caller-supplied minimum", () => {
    const returns = series("0.01", "-0.02", "0.03", "0.005");

    expect(() =>
      portfolioRiskAdjustedReturn(returns, { minimumObservations: 5 })
    ).toThrowError(
      expect.objectContaining({ code: "insufficient-observations" })
    );
    expect(
      portfolioRiskAdjustedReturn(returns, {
        minimumObservations: 4,
      }).isPositive()
    ).toBe(true);
  });

  it("throws a typed error for a zero-volatility series", () => {
    for (const returns of [series("0.02", "0.02"), series("0", "0", "0")]) {
      try {
        portfolioRiskAdjustedReturn(returns);
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(PortfolioRiskAdjustedReturnError);
        expect((error as PortfolioRiskAdjustedReturnError).code).toBe(
          "zero-volatility"
        );
      }
    }
  });

  it("rejects an invalid minimum observation count", () => {
    const returns = series("0.01", "-0.02", "0.03");

    for (const minimumObservations of [0, 1, 2.5, Number.NaN]) {
      expect(() =>
        portfolioRiskAdjustedReturn(returns, { minimumObservations })
      ).toThrowError(
        expect.objectContaining({ code: "invalid-minimum-observations" })
      );
    }
  });

  it("is pure and deterministic", () => {
    const returns = series("0.03", "-0.01", "0.02", "0.005");
    const before = returns.map((value) => value.toString());

    const first = portfolioRiskAdjustedReturn(returns);
    const second = portfolioRiskAdjustedReturn(returns);

    expect(first.toString()).toBe(second.toString());
    expect(returns.map((value) => value.toString())).toEqual(before);
  });
});
