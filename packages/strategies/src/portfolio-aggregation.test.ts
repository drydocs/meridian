import { describe, expect, it } from "vitest";
import {
  FixedPointDecimal,
  Portfolio,
  ReturnAggregationError,
  aggregatePortfolioReturns,
  extractRunPortfolioReturns,
  isReturnAggregationError,
} from "./index";
import type { AssetSymbol, PriceSet, RunPortfolioReturns } from "./index";

const D = (value: string) => FixedPointDecimal.fromString(value);

const USDC: AssetSymbol = "USDC";
const EURC: AssetSymbol = "EURC";
const XLM: AssetSymbol = "XLM";

function priceTable(entries: ReadonlyArray<[AssetSymbol, string]>): PriceSet {
  return new Map(entries.map(([asset, price]) => [asset, D(price)]));
}

describe("aggregatePortfolioReturns", () => {
  it("handles an empty set of runs with default and explicit target quote assets", () => {
    const defaultResult = aggregatePortfolioReturns([]);
    expect(defaultResult.quoteAsset).toBe(USDC);
    expect(defaultResult.totalRealized.toString()).toBe("0");
    expect(defaultResult.totalUnrealized.toString()).toBe("0");
    expect(defaultResult.totalReturn.toString()).toBe("0");
    expect(defaultResult.runCount).toBe(0);
    expect(defaultResult.runs).toEqual([]);

    const explicitResult = aggregatePortfolioReturns([], {
      targetQuoteAsset: XLM,
    });
    expect(explicitResult.quoteAsset).toBe(XLM);
    expect(explicitResult.totalRealized.toString()).toBe("0");
    expect(explicitResult.totalUnrealized.toString()).toBe("0");
    expect(explicitResult.totalReturn.toString()).toBe("0");
    expect(explicitResult.runCount).toBe(0);
    expect(explicitResult.runs).toEqual([]);
  });

  it("aggregates a single run without conversion and preserves traceability", () => {
    const run: RunPortfolioReturns = {
      runId: "run-1",
      quoteAsset: USDC,
      realized: D("42.125"),
      unrealized: D("-7.5"),
    };

    const result = aggregatePortfolioReturns([run]);
    expect(result.quoteAsset).toBe(USDC);
    expect(result.runCount).toBe(1);
    expect(result.totalRealized.toString()).toBe("42.125");
    expect(result.totalUnrealized.toString()).toBe("-7.5");
    expect(result.totalReturn.toString()).toBe("34.625");

    expect(result.runs).toHaveLength(1);
    const entry = result.runs[0]!;
    expect(entry.runId).toBe("run-1");
    expect(entry.sourceQuoteAsset).toBe(USDC);
    expect(entry.sourceRealized.toString()).toBe("42.125");
    expect(entry.sourceUnrealized.toString()).toBe("-7.5");
    expect(entry.quoteAsset).toBe(USDC);
    expect(entry.realized.toString()).toBe("42.125");
    expect(entry.unrealized.toString()).toBe("-7.5");
    expect(entry.totalReturn.toString()).toBe("34.625");
    expect(entry.converted).toBe(false);
    expect(entry.conversionRate.toString()).toBe("1");
  });

  it("aggregates several runs in the same quote asset with exact stroop totals", () => {
    const runs: readonly RunPortfolioReturns[] = [
      {
        runId: "run-a",
        quoteAsset: USDC,
        realized: D("100.0000003"),
        unrealized: D("25.5000001"),
      },
      {
        runId: "run-b",
        quoteAsset: USDC,
        realized: D("-30.0000001"),
        unrealized: D("-10.2500004"),
      },
      {
        runId: "run-c",
        quoteAsset: USDC,
        realized: D("0"),
        unrealized: D("14.7500003"),
      },
    ];

    const result = aggregatePortfolioReturns(runs);
    expect(result.quoteAsset).toBe(USDC);
    expect(result.runCount).toBe(3);
    expect(result.totalRealized.toString()).toBe("70.0000002");
    expect(result.totalUnrealized.toString()).toBe("30");
    expect(result.totalReturn.toString()).toBe("100.0000002");

    // Per-run amounts remain traceable in input order and sum exactly to totals.
    expect(result.runs.map((r) => r.runId)).toEqual([
      "run-a",
      "run-b",
      "run-c",
    ]);
    const summedRealized = result.runs.reduce(
      (acc, r) => acc.add(r.realized),
      D("0")
    );
    const summedUnrealized = result.runs.reduce(
      (acc, r) => acc.add(r.unrealized),
      D("0")
    );
    const summedTotal = result.runs.reduce(
      (acc, r) => acc.add(r.totalReturn),
      D("0")
    );
    expect(summedRealized.equals(result.totalRealized)).toBe(true);
    expect(summedUnrealized.equals(result.totalUnrealized)).toBe(true);
    expect(summedTotal.equals(result.totalReturn)).toBe(true);
  });

  it("converts runs with mixed quote assets when a price table is provided", () => {
    const prices = priceTable([
      [USDC, "1"],
      [EURC, "1.08"],
      [XLM, "0.25"],
    ]);

    const runs: readonly RunPortfolioReturns[] = [
      {
        runId: "usdc-run",
        quoteAsset: USDC,
        realized: D("50"),
        unrealized: D("10"),
      },
      {
        runId: "eurc-run",
        quoteAsset: EURC,
        realized: D("100"),
        unrealized: D("-50"),
      },
      {
        runId: "xlm-run",
        quoteAsset: XLM,
        realized: D("400"),
        unrealized: D("80"),
      },
    ];

    const result = aggregatePortfolioReturns(runs, {
      targetQuoteAsset: USDC,
      prices,
    });

    expect(result.quoteAsset).toBe(USDC);
    // USDC: 50 realized, 10 unrealized
    // EURC @ 1.08: 108 realized, -54 unrealized
    // XLM @ 0.25: 100 realized, 20 unrealized
    expect(result.totalRealized.toString()).toBe("258");
    expect(result.totalUnrealized.toString()).toBe("-24");
    expect(result.totalReturn.toString()).toBe("234");

    const eurcEntry = result.runs[1]!;
    expect(eurcEntry.converted).toBe(true);
    expect(eurcEntry.sourceQuoteAsset).toBe(EURC);
    expect(eurcEntry.sourceRealized.toString()).toBe("100");
    expect(eurcEntry.sourceUnrealized.toString()).toBe("-50");
    expect(eurcEntry.realized.toString()).toBe("108");
    expect(eurcEntry.unrealized.toString()).toBe("-54");
    expect(eurcEntry.conversionRate.toString()).toBe("1.08");

    const xlmEntry = result.runs[2]!;
    expect(xlmEntry.converted).toBe(true);
    expect(xlmEntry.realized.toString()).toBe("100");
    expect(xlmEntry.unrealized.toString()).toBe("20");
    expect(xlmEntry.conversionRate.toString()).toBe("0.25");

    // Per-run converted amounts sum exactly to aggregated totals.
    expect(
      result.runs.reduce((acc, r) => acc.add(r.realized), D("0")).toString()
    ).toBe(result.totalRealized.toString());
    expect(
      result.runs.reduce((acc, r) => acc.add(r.unrealized), D("0")).toString()
    ).toBe(result.totalUnrealized.toString());
  });

  it("converts a single run into a different target quote asset using non-unit target price", () => {
    const prices = priceTable([
      [USDC, "1"],
      [XLM, "0.25"],
    ]);

    const result = aggregatePortfolioReturns(
      [
        {
          runId: "usdc-to-xlm",
          quoteAsset: USDC,
          realized: D("10"),
          unrealized: D("-2.5"),
        },
      ],
      { targetQuoteAsset: XLM, prices }
    );

    expect(result.quoteAsset).toBe(XLM);
    expect(result.totalRealized.toString()).toBe("40");
    expect(result.totalUnrealized.toString()).toBe("-10");
    expect(result.totalReturn.toString()).toBe("30");
    expect(result.runs[0]!.converted).toBe(true);
    expect(result.runs[0]!.conversionRate.toString()).toBe("4");
  });

  it("maintains exact sum reconciliation when conversion truncates fractional stroops", () => {
    const prices = priceTable([
      [USDC, "1"],
      [EURC, "1.0000003"],
      [XLM, "0.3"],
    ]);

    const result = aggregatePortfolioReturns(
      [
        {
          runId: "r1",
          quoteAsset: EURC,
          realized: D("1.1111111"),
          unrealized: D("2.2222222"),
        },
        {
          runId: "r2",
          quoteAsset: USDC,
          realized: D("3.3333333"),
          unrealized: D("-1.1111111"),
        },
      ],
      { targetQuoteAsset: XLM, prices }
    );

    const sumRealized = result.runs.reduce(
      (acc, r) => acc.add(r.realized),
      D("0")
    );
    const sumUnrealized = result.runs.reduce(
      (acc, r) => acc.add(r.unrealized),
      D("0")
    );
    expect(sumRealized.equals(result.totalRealized)).toBe(true);
    expect(sumUnrealized.equals(result.totalUnrealized)).toBe(true);
    expect(
      result.totalRealized
        .add(result.totalUnrealized)
        .equals(result.totalReturn)
    ).toBe(true);
  });

  it("rejects mixed quote assets with a typed error when no price table is provided", () => {
    const runs: readonly RunPortfolioReturns[] = [
      {
        runId: "run-usdc",
        quoteAsset: USDC,
        realized: D("10"),
        unrealized: D("5"),
      },
      {
        runId: "run-eurc",
        quoteAsset: EURC,
        realized: D("20"),
        unrealized: D("3"),
      },
    ];

    let caught: unknown;
    try {
      aggregatePortfolioReturns(runs);
    } catch (error) {
      caught = error;
    }

    expect(isReturnAggregationError(caught)).toBe(true);
    expect(caught).toBeInstanceOf(ReturnAggregationError);
    if (isReturnAggregationError(caught)) {
      expect(caught.reason).toBe("quote-asset-mismatch");
      expect(caught.runId).toBe("run-eurc");
      expect(caught.sourceQuoteAsset).toBe(EURC);
      expect(caught.targetQuoteAsset).toBe(USDC);
    }
    expect(isReturnAggregationError(new Error("other"))).toBe(false);
  });

  it("rejects missing conversion prices for either source or target quote asset", () => {
    const run: RunPortfolioReturns = {
      runId: "run-eurc",
      quoteAsset: EURC,
      realized: D("10"),
      unrealized: D("5"),
    };

    try {
      aggregatePortfolioReturns([run], {
        targetQuoteAsset: USDC,
        prices: priceTable([[USDC, "1"]]),
      });
      expect.unreachable("expected missing source price error");
    } catch (error) {
      expect(isReturnAggregationError(error)).toBe(true);
      if (isReturnAggregationError(error)) {
        expect(error.reason).toBe("missing-conversion-price");
        expect(error.missingAsset).toBe(EURC);
      }
    }

    try {
      aggregatePortfolioReturns([run], {
        targetQuoteAsset: USDC,
        prices: priceTable([[EURC, "1.08"]]),
      });
      expect.unreachable("expected missing target price error");
    } catch (error) {
      expect(isReturnAggregationError(error)).toBe(true);
      if (isReturnAggregationError(error)) {
        expect(error.reason).toBe("missing-conversion-price");
        expect(error.missingAsset).toBe(USDC);
      }
    }
  });

  it("rejects zero or negative conversion prices with a typed error", () => {
    const run: RunPortfolioReturns = {
      runId: "run-xlm",
      quoteAsset: XLM,
      realized: D("100"),
      unrealized: D("20"),
    };

    try {
      aggregatePortfolioReturns([run], {
        targetQuoteAsset: USDC,
        prices: priceTable([
          [XLM, "0"],
          [USDC, "1"],
        ]),
      });
      expect.unreachable("expected invalid source price error");
    } catch (error) {
      expect(isReturnAggregationError(error)).toBe(true);
      if (isReturnAggregationError(error)) {
        expect(error.reason).toBe("invalid-conversion-price");
        expect(error.missingAsset).toBe(XLM);
      }
    }

    try {
      aggregatePortfolioReturns([run], {
        targetQuoteAsset: USDC,
        prices: priceTable([
          [XLM, "0.25"],
          [USDC, "-1"],
        ]),
      });
      expect.unreachable("expected invalid target price error");
    } catch (error) {
      expect(isReturnAggregationError(error)).toBe(true);
      if (isReturnAggregationError(error)) {
        expect(error.reason).toBe("invalid-conversion-price");
        expect(error.missingAsset).toBe(USDC);
      }
    }
  });

  it("rejects empty and duplicate run ids", () => {
    try {
      aggregatePortfolioReturns([
        {
          runId: "   ",
          quoteAsset: USDC,
          realized: D("1"),
          unrealized: D("2"),
        },
      ]);
      expect.unreachable("expected empty-run-id error");
    } catch (error) {
      expect(isReturnAggregationError(error)).toBe(true);
      if (isReturnAggregationError(error)) {
        expect(error.reason).toBe("empty-run-id");
      }
    }

    try {
      aggregatePortfolioReturns([
        {
          runId: "dup",
          quoteAsset: USDC,
          realized: D("1"),
          unrealized: D("2"),
        },
        {
          runId: "dup",
          quoteAsset: USDC,
          realized: D("3"),
          unrealized: D("4"),
        },
      ]);
      expect.unreachable("expected duplicate-run-id error");
    } catch (error) {
      expect(isReturnAggregationError(error)).toBe(true);
      if (isReturnAggregationError(error)) {
        expect(error.reason).toBe("duplicate-run-id");
        expect(error.runId).toBe("dup");
      }
    }
  });

  it("extracts realized and unrealized returns directly from Portfolio instances", () => {
    const p1 = new Portfolio(D("1000"));
    p1.applyFill({ asset: XLM, size: D("100"), price: D("0.2") });
    p1.applyFill({ asset: XLM, size: D("-40"), price: D("0.3") }); // +4 realized, 60 remaining @ 0.2

    const p2 = new Portfolio(D("500"));
    p2.applyFill({ asset: EURC, size: D("10"), price: D("1.1") }); // 10 EURC @ 1.1

    const markPrices = priceTable([
      [XLM, "0.25"], // p1 unrealized = 60 * (0.25 - 0.2) = 3
      [EURC, "1.05"], // p2 unrealized = 10 * (1.05 - 1.1) = -0.5
    ]);

    const run1 = extractRunPortfolioReturns("portfolio-1", p1, markPrices);
    const run2 = extractRunPortfolioReturns(
      "portfolio-2",
      p2,
      markPrices,
      USDC
    );

    const aggregated = aggregatePortfolioReturns([run1, run2]);
    expect(aggregated.quoteAsset).toBe(USDC);
    expect(aggregated.totalRealized.toString()).toBe("4");
    expect(aggregated.totalUnrealized.toString()).toBe("2.5");
    expect(aggregated.totalReturn.toString()).toBe("6.5");

    expect(() => extractRunPortfolioReturns("", p1, markPrices)).toThrow(
      ReturnAggregationError
    );
  });

  it("is deterministic and does not mutate input arrays or price maps", () => {
    const runs: RunPortfolioReturns[] = [
      {
        runId: "r1",
        quoteAsset: USDC,
        realized: D("12.5"),
        unrealized: D("3.25"),
      },
      {
        runId: "r2",
        quoteAsset: EURC,
        realized: D("10"),
        unrealized: D("-2"),
      },
    ];
    const prices = priceTable([
      [USDC, "1"],
      [EURC, "1.1"],
    ]);
    const snapshotRuns = [...runs];
    const snapshotPrices = new Map(prices);

    const first = aggregatePortfolioReturns(runs, {
      targetQuoteAsset: USDC,
      prices,
    });
    const second = aggregatePortfolioReturns(runs, {
      targetQuoteAsset: USDC,
      prices,
    });

    expect(first.totalRealized.equals(second.totalRealized)).toBe(true);
    expect(first.totalUnrealized.equals(second.totalUnrealized)).toBe(true);
    expect(first.totalReturn.equals(second.totalReturn)).toBe(true);
    expect(runs).toEqual(snapshotRuns);
    expect(prices).toEqual(snapshotPrices);
  });
});
