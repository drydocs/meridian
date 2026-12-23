import { describe, expect, it } from "vitest";
import { Decimal } from "./decimal";
import {
  RateSpreadError,
  rateSpreadsByAsset,
  type MarketRate,
} from "./rate-spread";

const SCALE = 18;

/** Exact decimal literals, so every golden value can be checked by hand. */
function market(
  marketId: string,
  asset: string,
  grossRate: string,
  fees: string
): MarketRate {
  return {
    marketId,
    asset,
    grossRate: Decimal.fromString(grossRate, SCALE),
    fees: Decimal.fromString(fees, SCALE),
  };
}

describe("rateSpreadsByAsset", () => {
  it("reports a positive spread from net rates, not gross rates", () => {
    // Net rates: alpha 0.08 - 0.01 = 0.07, beta 0.06 - 0.005 = 0.055,
    // gamma 0.05 - 0 = 0.05. Spread is 0.07 - 0.05 = 0.02, while the
    // gross spread would have been 0.08 - 0.05 = 0.03.
    const [usdc] = rateSpreadsByAsset([
      market("alpha", "USDC", "0.08", "0.01"),
      market("beta", "USDC", "0.06", "0.005"),
      market("gamma", "USDC", "0.05", "0"),
    ]);

    expect(usdc!.asset).toBe("USDC");
    expect(usdc!.markets.map((entry) => entry.netRate.toString())).toEqual([
      "0.070000000000000000",
      "0.055000000000000000",
      "0.050000000000000000",
    ]);
    expect(usdc!.highest.marketId).toBe("alpha");
    expect(usdc!.lowest.marketId).toBe("gamma");
    expect(usdc!.spread?.toString()).toBe("0.020000000000000000");
  });

  it("reports a spread of exactly zero when fees erase the gross gap", () => {
    // Gross spread is 0.08 - 0.06 = 0.02, but both net rates are 0.05.
    const [usdc] = rateSpreadsByAsset([
      market("alpha", "USDC", "0.08", "0.03"),
      market("beta", "USDC", "0.06", "0.01"),
    ]);

    expect(usdc!.spread).not.toBeNull();
    expect(usdc!.spread!.isZero()).toBe(true);
    expect(usdc!.spread!.toString()).toBe("0.000000000000000000");
  });

  it("returns no spread for a single-market asset", () => {
    const [usdc] = rateSpreadsByAsset([
      market("alpha", "USDC", "0.08", "0.01"),
    ]);

    expect(usdc!.spread).toBeNull();
    // The net rate itself is still computed for the table row.
    expect(usdc!.markets[0]!.netRate.toString()).toBe("0.070000000000000000");
    expect(usdc!.highest.marketId).toBe("alpha");
    expect(usdc!.lowest.marketId).toBe("alpha");
  });

  it("returns an empty report for no markets", () => {
    expect(rateSpreadsByAsset([])).toEqual([]);
  });

  it("keeps a negative net rate instead of flooring it at zero", () => {
    // alpha nets 0.01 - 0.02 = -0.01; beta nets 0.02. Spread is 0.03.
    const [usdc] = rateSpreadsByAsset([
      market("alpha", "USDC", "0.01", "0.02"),
      market("beta", "USDC", "0.02", "0"),
    ]);

    expect(usdc!.lowest.marketId).toBe("alpha");
    expect(usdc!.lowest.netRate.toString()).toBe("-0.010000000000000000");
    expect(usdc!.spread?.toString()).toBe("0.030000000000000000");
  });

  it("groups by asset in first-appearance order, hiding only single markets", () => {
    const report = rateSpreadsByAsset([
      market("alpha", "USDC", "0.08", "0.01"),
      market("alpha", "EURC", "0.04", "0.01"),
      market("beta", "USDC", "0.06", "0.01"),
    ]);

    expect(report.map((entry) => entry.asset)).toEqual(["USDC", "EURC"]);
    // The same market quoting two assets is not a duplicate.
    expect(report[0]!.spread?.toString()).toBe("0.020000000000000000");
    expect(report[1]!.spread).toBeNull();
  });

  it("keeps the first declared market on a tie for highest and lowest", () => {
    const [usdc] = rateSpreadsByAsset([
      market("alpha", "USDC", "0.07", "0.01"),
      market("beta", "USDC", "0.08", "0.02"),
      market("gamma", "USDC", "0.05", "0"),
      market("delta", "USDC", "0.06", "0.01"),
    ]);

    // alpha and beta both net 0.06; gamma and delta both net 0.05.
    expect(usdc!.highest.marketId).toBe("alpha");
    expect(usdc!.lowest.marketId).toBe("gamma");
    expect(usdc!.spread?.toString()).toBe("0.010000000000000000");
  });

  it("is exact beyond float precision at scale 18", () => {
    const [usdc] = rateSpreadsByAsset([
      market("alpha", "USDC", "0.123456789012345678", "0.000000000000000001"),
      market("beta", "USDC", "0.123456789012345670", "0"),
    ]);

    expect(usdc!.highest.netRate.toString()).toBe("0.123456789012345677");
    expect(usdc!.spread?.toString()).toBe("0.000000000000000007");
  });

  it("rejects a market quoting the same asset twice", () => {
    expect(() =>
      rateSpreadsByAsset([
        market("alpha", "USDC", "0.08", "0.01"),
        market("alpha", "USDC", "0.07", "0.01"),
      ])
    ).toThrowError(
      expect.objectContaining({
        name: "RateSpreadError",
        code: "duplicate-market",
        marketId: "alpha",
      })
    );
  });

  it("rejects negative fees with a stable code", () => {
    let caught: unknown;
    try {
      rateSpreadsByAsset([market("alpha", "USDC", "0.08", "-0.01")]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(RateSpreadError);
    expect((caught as RateSpreadError).code).toBe("negative-fees");
  });

  it("rejects blank market ids and blank assets with stable codes", () => {
    expect(() =>
      rateSpreadsByAsset([market("  ", "USDC", "0.08", "0.01")])
    ).toThrowError(expect.objectContaining({ code: "empty-market-id" }));
    expect(() =>
      rateSpreadsByAsset([market("alpha", " ", "0.08", "0.01")])
    ).toThrowError(
      expect.objectContaining({ code: "empty-asset", marketId: "alpha" })
    );
  });
});
