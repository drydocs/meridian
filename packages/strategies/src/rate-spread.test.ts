import { describe, expect, it } from "vitest";
import { Decimal } from "./decimal";
import {
  computeNetRate,
  computeRateSpreads,
  type MarketRateQuote,
} from "./rate-spread";

function quote(
  asset: string,
  market: string,
  grossRate: string,
  ...fees: string[]
): MarketRateQuote {
  return {
    asset,
    market,
    grossRate: Decimal.fromString(grossRate),
    fees: fees.map((fee) => Decimal.fromString(fee)),
  };
}

describe("computeNetRate", () => {
  it("subtracts every fee from the gross rate", () => {
    const net = computeNetRate(Decimal.fromString("0.08"), [
      Decimal.fromString("0.01"),
      Decimal.fromString("0.005"),
    ]);
    expect(net.eq("0.065")).toBe(true);
  });

  it("returns the gross rate when there are no fees", () => {
    expect(computeNetRate(Decimal.fromString("0.08"), []).eq("0.08")).toBe(
      true
    );
  });

  it("goes negative when fees exceed the gross rate", () => {
    const net = computeNetRate(Decimal.fromString("0.01"), [
      Decimal.fromString("0.03"),
    ]);
    expect(net.eq("-0.02")).toBe(true);
  });

  it("rejects a negative fee", () => {
    expect(() =>
      computeNetRate(Decimal.fromString("0.08"), [Decimal.fromString("-0.01")])
    ).toThrow(RangeError);
  });
});

describe("computeRateSpreads", () => {
  it("reports a positive spread from net rather than gross rates", () => {
    const [usdc] = computeRateSpreads([
      quote("USDC", "a", "0.05", "0.01"),
      quote("USDC", "b", "0.10", "0.02"),
      quote("USDC", "c", "0.07", "0.01"),
    ]);

    expect(usdc?.markets.map(({ netRate }) => netRate.toFixed(2))).toEqual([
      "0.04",
      "0.08",
      "0.06",
    ]);
    // The gross gap is 0.05.
    expect(usdc?.spread?.eq("0.04")).toBe(true);
  });

  it("reports zero, not null, when fees erase the gross spread", () => {
    const [usdc] = computeRateSpreads([
      quote("USDC", "a", "0.08", "0.03"),
      quote("USDC", "b", "0.05"),
    ]);
    expect(usdc?.spread?.isZero()).toBe(true);
  });

  it("stays positive when fees reverse which market pays more", () => {
    const [usdc] = computeRateSpreads([
      quote("USDC", "a", "0.08", "0.05"),
      quote("USDC", "b", "0.06", "0.01"),
    ]);
    expect(usdc?.spread?.eq("0.02")).toBe(true);
  });

  it("reports no spread for a single-market asset", () => {
    const [xlm] = computeRateSpreads([quote("XLM", "a", "0.03", "0.01")]);
    expect(xlm?.markets).toHaveLength(1);
    expect(xlm?.markets[0]?.netRate.eq("0.02")).toBe(true);
    expect(xlm?.spread).toBeNull();
  });

  it("keeps assets separate and in first-quoted order", () => {
    const spreads = computeRateSpreads([
      quote("XLM", "a", "0.03"),
      quote("USDC", "a", "0.05"),
      quote("XLM", "b", "0.04"),
    ]);
    expect(spreads.map(({ asset }) => asset)).toEqual(["XLM", "USDC"]);
    expect(spreads[0]?.spread?.eq("0.01")).toBe(true);
    expect(spreads[1]?.spread).toBeNull();
  });

  it("is exact across rates held at different scales", () => {
    const [usdc] = computeRateSpreads([
      {
        asset: "USDC",
        market: "a",
        grossRate: Decimal.fromString("0.050000000000000001", 18),
        fees: [],
      },
      quote("USDC", "b", "0.05"),
    ]);
    expect(usdc?.spread?.eq("0.000000000000000001")).toBe(true);
  });

  it("returns nothing for no quotes", () => {
    expect(computeRateSpreads([])).toEqual([]);
  });

  it("rejects a market that quotes the same asset twice", () => {
    expect(() =>
      computeRateSpreads([
        quote("USDC", "a", "0.05"),
        quote("USDC", "a", "0.06"),
      ])
    ).toThrow("Market a quotes USDC more than once");
  });
});
