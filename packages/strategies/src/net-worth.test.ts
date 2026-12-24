import { describe, expect, it } from "vitest";
import {
  FixedPointDecimal,
  NetWorthError,
  Portfolio,
  calculateNetWorth,
  calculateNetWorthChange,
  isNetWorthError,
} from "./index";
import type { AssetSymbol, PriceSet, ValuedPosition } from "./index";

const D = (value: string) => FixedPointDecimal.fromString(value);
const prices = (entries: Partial<Record<AssetSymbol, string>>): PriceSet =>
  new Map(
    Object.entries(entries).map(([asset, price]) => [
      asset as AssetSymbol,
      D(price),
    ])
  );
const position = (
  id: string,
  asset: AssetSymbol,
  value: string
): ValuedPosition => ({ id, asset, value: D(value) });

function catchError(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("calculateNetWorth", () => {
  it("values a single position in quote and USD units", () => {
    const result = calculateNetWorth({
      positions: [position("run-1", "XLM", "1000")],
      quoteAsset: "XLM",
      usdPrices: prices({ XLM: "0.25" }),
    });

    expect(result.quoteAsset).toBe("XLM");
    expect(result.quoteTotal.toString()).toBe("1000");
    expect(result.usdTotal.toString()).toBe("250");
  });

  it("combines positions in different assets and reports each price used", () => {
    const result = calculateNetWorth({
      positions: [
        position("xlm-run", "XLM", "1000"),
        position("usdc-run", "USDC", "100"),
        position("eurc-run", "EURC", "50"),
      ],
      quoteAsset: "XLM",
      usdPrices: prices({ XLM: "0.25", USDC: "0.99", EURC: "1.1" }),
    });

    // XLM: 1000 + 99 / 0.25 + 55 / 0.25; USD: 250 + 99 + 55
    expect(result.quoteTotal.toString()).toBe("1616");
    expect(result.usdTotal.toString()).toBe("404");
    expect(result.quoteUsdPrice.toString()).toBe("0.25");
    expect(
      result.positions.map((p) => [
        p.id,
        p.usdPrice.toString(),
        p.quoteValue.toString(),
        p.usdValue.toString(),
      ])
    ).toEqual([
      ["xlm-run", "0.25", "1000", "250"],
      ["usdc-run", "0.99", "396", "99"],
      ["eurc-run", "1.1", "220", "55"],
    ]);
  });

  it("subtracts a position with negative value", () => {
    const result = calculateNetWorth({
      positions: [
        position("long", "XLM", "100"),
        position("debt", "USDC", "-10"),
      ],
      quoteAsset: "XLM",
      usdPrices: prices({ XLM: "0.5", USDC: "1" }),
    });

    expect(result.quoteTotal.toString()).toBe("80");
    expect(result.usdTotal.toString()).toBe("40");
  });

  it("returns zero totals for no positions", () => {
    const result = calculateNetWorth({
      positions: [],
      quoteAsset: "XLM",
      usdPrices: prices({ XLM: "0.25" }),
    });

    expect(result.quoteTotal.toString()).toBe("0");
    expect(result.usdTotal.toString()).toBe("0");
    expect(result.positions).toEqual([]);
  });

  it("accepts the total value of a Portfolio run", () => {
    const portfolio = new Portfolio(D("1000"));
    portfolio.applyFill({ asset: "XLM", size: D("400"), price: D("0.25") });

    const result = calculateNetWorth({
      positions: [
        {
          id: "run-1",
          asset: "USDC",
          value: portfolio.totalValue(prices({ XLM: "0.5" })),
        },
      ],
      quoteAsset: "XLM",
      usdPrices: prices({ XLM: "0.5", USDC: "1" }),
    });

    expect(result.usdTotal.toString()).toBe("1100");
    expect(result.quoteTotal.toString()).toBe("2200");
  });

  it("keeps a position in the quote asset exact when its USD value rounds", () => {
    const result = calculateNetWorth({
      positions: [position("run-1", "XLM", "0.0000003")],
      quoteAsset: "XLM",
      usdPrices: prices({ XLM: "0.3333333" }),
    });

    expect(result.quoteTotal.toString()).toBe("0.0000003");
    expect(result.usdTotal.toString()).toBe("0");
  });

  it("truncates toward zero and keeps totals equal to the sum of positions", () => {
    const result = calculateNetWorth({
      positions: [
        position("a", "USDC", "1"),
        position("b", "USDC", "1"),
        position("c", "USDC", "-0.5"),
      ],
      quoteAsset: "XLM",
      usdPrices: prices({ XLM: "0.3", USDC: "1" }),
    });

    expect(result.positions.map((p) => p.quoteValue.toString())).toEqual([
      "3.3333333",
      "3.3333333",
      "-1.6666666",
    ]);
    expect(result.quoteTotal.toString()).toBe("5");
    expect(result.usdTotal.toString()).toBe("1.5");
  });

  it("stays exact beyond the safe integer range", () => {
    const result = calculateNetWorth({
      positions: [position("large", "XLM", "9007199254740993.0000001")],
      quoteAsset: "XLM",
      usdPrices: prices({ XLM: "2" }),
    });

    expect(result.quoteTotal.toString()).toBe("9007199254740993.0000001");
    expect(result.usdTotal.toString()).toBe("18014398509481986.0000002");
  });

  it.each<{ missing: AssetSymbol; usdPrices: PriceSet }>([
    { missing: "XLM", usdPrices: prices({ USDC: "1" }) },
    { missing: "USDC", usdPrices: prices({ XLM: "0.25" }) },
  ])("throws a typed error when $missing has no price", (testCase) => {
    const error = catchError(() =>
      calculateNetWorth({
        positions: [position("run-1", "USDC", "100")],
        quoteAsset: "XLM",
        usdPrices: testCase.usdPrices,
      })
    );

    expect(error).toBeInstanceOf(NetWorthError);
    expect(isNetWorthError(error)).toBe(true);
    expect(error).toMatchObject({
      reason: "missing-price",
      asset: testCase.missing,
    });
  });

  it.each(["0", "-0.25"])("rejects a price of %s", (price) => {
    const error = catchError(() =>
      calculateNetWorth({
        positions: [],
        quoteAsset: "XLM",
        usdPrices: prices({ XLM: price }),
      })
    );

    expect(error).toMatchObject({
      name: "NetWorthError",
      reason: "non-positive-price",
      asset: "XLM",
    });
  });
});

describe("calculateNetWorthChange", () => {
  const netWorth = (
    value: string,
    xlmPrice: string,
    quoteAsset: AssetSymbol = "XLM"
  ) =>
    calculateNetWorth({
      positions: [position("run-1", "XLM", value)],
      quoteAsset,
      usdPrices: prices({ XLM: xlmPrice, USDC: "1" }),
    });

  it("shows a pure price move only in USD", () => {
    const change = calculateNetWorthChange(
      netWorth("1000", "0.25"),
      netWorth("1000", "0.2")
    );

    expect(change.quoteAsset).toBe("XLM");
    expect(change.quoteChange.toString()).toBe("0");
    expect(change.usdChange.toString()).toBe("-50");
    expect(change.startQuoteUsdPrice.toString()).toBe("0.25");
    expect(change.endQuoteUsdPrice.toString()).toBe("0.2");
  });

  it("reports a gain in XLM alongside a loss in USD", () => {
    const change = calculateNetWorthChange(
      netWorth("1000", "0.25"),
      netWorth("1100", "0.2")
    );

    expect(change.quoteChange.toString()).toBe("100");
    expect(change.usdChange.toString()).toBe("-30");
  });

  it("rejects net worths in different quote assets", () => {
    const error = catchError(() =>
      calculateNetWorthChange(
        netWorth("1000", "0.25"),
        netWorth("1000", "0.25", "USDC")
      )
    );

    expect(error).toMatchObject({
      name: "NetWorthError",
      reason: "quote-asset-mismatch",
      asset: "USDC",
    });
    expect(isNetWorthError(new Error("other"))).toBe(false);
  });
});
