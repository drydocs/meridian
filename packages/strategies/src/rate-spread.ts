import { Decimal } from "./decimal";

/**
 * Rate spread net of fees, per asset across markets (#1786).
 *
 * The comparison table (#1255) shows each market's rate on its own. A user
 * deciding where to deposit needs the gap between markets after fees,
 * because a small gross spread can disappear once each market's fees are
 * counted. This module is the SDK calculation behind that display, so the
 * app reads the same value the engine computes; the table itself lands
 * with #1255 and only has to render `spread` (hiding it when it is `null`).
 *
 * Conventions, matching rate-trend.ts and composition/net-exposure.ts:
 * - Pure and deterministic: same markets, same report. No clock, no I/O, no
 *   floating-point step; arithmetic is `Decimal` at scale 18 (or the widest
 *   input scale when larger).
 * - `netRate = grossRate - fees`, where `fees` is expressed in the same
 *   rate units as `grossRate` (for example `0.005` for half a percentage
 *   point of annualised fees). Converting a market's fee schedule into
 *   that rate equivalent is the caller's job; this module never invents a
 *   fee model.
 * - The spread for an asset is the highest net rate minus the lowest net
 *   rate across its markets, so it is never negative. A spread of exactly
 *   zero means fees erased the gross gap; it is reported, not hidden.
 * - An asset with a single market has no spread: `spread` is `null`, which
 *   is how the table knows to hide it. Zero and `null` are different
 *   answers and are never conflated.
 * - A net rate may be negative (fees above the gross rate); that is a real
 *   outcome a user should see, so it is reported as-is rather than floored.
 * - Assets and their markets keep first-appearance (declaration) order, and
 *   ties for highest/lowest keep the first declared market, so the report
 *   lines up with the markets as declared.
 */

/** Scale used for spread arithmetic, matching rate-trend. */
const SPREAD_SCALE = 18;

export interface MarketRate {
  /** Stable market id. Must be non-empty; unique per asset. */
  readonly marketId: string;
  /** Asset this market quotes, for example `"USDC"`. Must be non-empty. */
  readonly asset: string;
  /** Gross rate before fees, as a fraction (for example `0.08` for 8%). */
  readonly grossRate: Decimal;
  /**
   * The market's fees in the same rate units as `grossRate`. Must not be
   * negative; a rebate that lifts the net rate belongs in `grossRate`.
   */
  readonly fees: Decimal;
}

export interface NetMarketRate {
  readonly marketId: string;
  readonly asset: string;
  /** Gross rate, rescaled to the report's working scale. */
  readonly grossRate: Decimal;
  /** Fees, rescaled to the report's working scale. */
  readonly fees: Decimal;
  /** `grossRate - fees`. May be negative when fees exceed the gross rate. */
  readonly netRate: Decimal;
}

export interface AssetRateSpread {
  readonly asset: string;
  /** Every market quoting this asset, in declaration order. */
  readonly markets: readonly NetMarketRate[];
  /** Market with the highest net rate; first declared wins a tie. */
  readonly highest: NetMarketRate;
  /** Market with the lowest net rate; first declared wins a tie. */
  readonly lowest: NetMarketRate;
  /**
   * `highest.netRate - lowest.netRate`, never negative. Exactly zero when
   * fees erase the gross gap. `null` when only one market quotes the
   * asset, so the table hides the spread instead of showing a fake zero.
   */
  readonly spread: Decimal | null;
}

export type RateSpreadErrorCode =
  "empty-market-id" | "empty-asset" | "duplicate-market" | "negative-fees";

/** Error thrown for every rejected spread request, carrying a stable code. */
export class RateSpreadError extends Error {
  readonly code: RateSpreadErrorCode;
  /** The offending market id, when one can be named. */
  readonly marketId: string | undefined;

  constructor(code: RateSpreadErrorCode, message: string, marketId?: string) {
    super(message);
    this.name = "RateSpreadError";
    this.code = code;
    this.marketId = marketId;
    // Keeps `instanceof` working when the class is down-levelled by a bundler.
    Object.setPrototypeOf(this, RateSpreadError.prototype);
  }
}

/**
 * Computes the net rate and the net-of-fees spread for each asset across
 * its markets. Assets appear in first-appearance order; an empty input
 * returns an empty report.
 *
 * @throws {RateSpreadError} with code `"empty-market-id"` for a blank
 *   market id, `"empty-asset"` for a blank asset, `"duplicate-market"` when
 *   the same market quotes the same asset twice (the same market quoting
 *   two different assets is fine), and `"negative-fees"` when a market's
 *   fees are below zero.
 */
export function rateSpreadsByAsset(
  markets: readonly MarketRate[]
): AssetRateSpread[] {
  const scale = markets.reduce(
    (widest, market) =>
      Math.max(widest, market.grossRate.scale, market.fees.scale),
    SPREAD_SCALE
  );

  const seen = new Set<string>();
  const byAsset = new Map<string, NetMarketRate[]>();

  for (const market of markets) {
    const marketId = market.marketId.trim();
    if (marketId.length === 0) {
      throw new RateSpreadError(
        "empty-market-id",
        "market ids must be non-empty"
      );
    }
    const asset = market.asset.trim();
    if (asset.length === 0) {
      throw new RateSpreadError(
        "empty-asset",
        `market "${marketId}" does not declare its asset`,
        marketId
      );
    }
    if (market.fees.isNegative()) {
      throw new RateSpreadError(
        "negative-fees",
        `market "${marketId}" has negative fees (${market.fees.toString()}); ` +
          "a rebate belongs in the gross rate",
        marketId
      );
    }

    const key = `${asset}\u0000${marketId}`;
    if (seen.has(key)) {
      throw new RateSpreadError(
        "duplicate-market",
        `market "${marketId}" quotes asset "${asset}" more than once`,
        marketId
      );
    }
    seen.add(key);

    const grossRate = market.grossRate.rescale(scale);
    const fees = market.fees.rescale(scale);
    const entry: NetMarketRate = {
      marketId,
      asset,
      grossRate,
      fees,
      netRate: grossRate.sub(fees),
    };

    const existing = byAsset.get(asset);
    if (existing === undefined) {
      byAsset.set(asset, [entry]);
    } else {
      existing.push(entry);
    }
  }

  return [...byAsset.entries()].map(([asset, assetMarkets]) => {
    let highest = assetMarkets[0]!;
    let lowest = assetMarkets[0]!;
    for (const market of assetMarkets) {
      // Strict comparisons keep the first declared market on a tie.
      if (market.netRate.gt(highest.netRate)) {
        highest = market;
      }
      if (market.netRate.lt(lowest.netRate)) {
        lowest = market;
      }
    }
    return {
      asset,
      markets: assetMarkets,
      highest,
      lowest,
      spread:
        assetMarkets.length < 2 ? null : highest.netRate.sub(lowest.netRate),
    };
  });
}
