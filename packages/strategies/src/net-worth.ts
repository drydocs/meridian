import type { PriceSet } from "./portfolio";
import { FixedPointDecimal, STROOPS_PER_UNIT } from "./types";
import type { AssetSymbol } from "./types";

export type NetWorthErrorReason =
  "missing-price" | "non-positive-price" | "quote-asset-mismatch";

export class NetWorthError extends Error {
  readonly reason: NetWorthErrorReason;
  /** The asset whose price or unit caused the error. */
  readonly asset: AssetSymbol;

  constructor(
    reason: NetWorthErrorReason,
    asset: AssetSymbol,
    message: string
  ) {
    super(message);
    this.name = "NetWorthError";
    this.reason = reason;
    this.asset = asset;
  }
}

export function isNetWorthError(error: unknown): error is NetWorthError {
  return error instanceof NetWorthError;
}

/**
 * A position already valued in `asset` units, for example a run's
 * `Portfolio.totalValue` in that run's quote asset. Negative means net debt.
 */
export interface ValuedPosition {
  readonly id: string;
  readonly asset: AssetSymbol;
  readonly value: FixedPointDecimal;
}

export interface NetWorthInput {
  readonly positions: readonly ValuedPosition[];
  readonly quoteAsset: AssetSymbol;
  /**
   * USD per unit of each asset. The quote asset and every position's asset
   * need an entry, stablecoins included: no asset is assumed to be worth $1.
   */
  readonly usdPrices: PriceSet;
}

export interface PositionNetWorth extends ValuedPosition {
  /** USD per unit of `asset` used for this position's conversions. */
  readonly usdPrice: FixedPointDecimal;
  readonly quoteValue: FixedPointDecimal;
  readonly usdValue: FixedPointDecimal;
}

export interface NetWorth {
  readonly quoteAsset: AssetSymbol;
  /** USD per unit of `quoteAsset` used for every conversion to quote units. */
  readonly quoteUsdPrice: FixedPointDecimal;
  /** Exact sum of `quoteValue` over `positions`. */
  readonly quoteTotal: FixedPointDecimal;
  /** Exact sum of `usdValue` over `positions`. */
  readonly usdTotal: FixedPointDecimal;
  /** Per-position conversions, in input order. */
  readonly positions: readonly PositionNetWorth[];
}

export interface NetWorthChange {
  readonly quoteAsset: AssetSymbol;
  readonly quoteChange: FixedPointDecimal;
  readonly usdChange: FixedPointDecimal;
  readonly startQuoteUsdPrice: FixedPointDecimal;
  readonly endQuoteUsdPrice: FixedPointDecimal;
}

function requireUsdPrice(
  usdPrices: PriceSet,
  asset: AssetSymbol
): FixedPointDecimal {
  const price = usdPrices.get(asset);
  if (price === undefined) {
    throw new NetWorthError(
      "missing-price",
      asset,
      `no USD price for ${asset}`
    );
  }
  if (price.toStroops() <= 0n) {
    throw new NetWorthError(
      "non-positive-price",
      asset,
      `USD price for ${asset} must be > 0, got ${price.toString()}`
    );
  }
  return price;
}

/**
 * Combined value of `positions` in the quote asset and in USD.
 *
 * Each conversion truncates toward zero once, and the totals sum the converted
 * positions. `usdTotal` can therefore differ from `quoteTotal * quoteUsdPrice`
 * by rounding when positions are held in different assets.
 *
 * @throws NetWorthError when a required price is missing or not positive.
 */
export function calculateNetWorth(input: NetWorthInput): NetWorth {
  const { quoteAsset, usdPrices } = input;
  const quoteUsdPrice = requireUsdPrice(usdPrices, quoteAsset);

  let quoteTotal = 0n;
  let usdTotal = 0n;
  const positions = input.positions.map(
    ({ id, asset, value }): PositionNetWorth => {
      const usdPrice = requireUsdPrice(usdPrices, asset);
      // Price-scaled product, kept undivided so that converting to quote units
      // does not inherit the rounding of the USD value.
      const scaledUsd = value.toStroops() * usdPrice.toStroops();
      const usdValue = scaledUsd / STROOPS_PER_UNIT;
      const quoteValue = scaledUsd / quoteUsdPrice.toStroops();
      usdTotal += usdValue;
      quoteTotal += quoteValue;
      return {
        id,
        asset,
        value,
        usdPrice,
        quoteValue: FixedPointDecimal.fromStroops(quoteValue),
        usdValue: FixedPointDecimal.fromStroops(usdValue),
      };
    }
  );

  return {
    quoteAsset,
    quoteUsdPrice,
    quoteTotal: FixedPointDecimal.fromStroops(quoteTotal),
    usdTotal: FixedPointDecimal.fromStroops(usdTotal),
    positions,
  };
}

/**
 * Change between two net worths, separately in quote units and in USD. The
 * quote asset's price at each end is included, so a USD change caused by the
 * quote asset's price is not mistaken for a result of the positions.
 *
 * @throws NetWorthError when the two use different quote assets.
 */
export function calculateNetWorthChange(
  start: NetWorth,
  end: NetWorth
): NetWorthChange {
  if (start.quoteAsset !== end.quoteAsset) {
    throw new NetWorthError(
      "quote-asset-mismatch",
      end.quoteAsset,
      `cannot compare net worth in ${start.quoteAsset} with net worth in ${end.quoteAsset}`
    );
  }
  return {
    quoteAsset: start.quoteAsset,
    quoteChange: end.quoteTotal.sub(start.quoteTotal),
    usdChange: end.usdTotal.sub(start.usdTotal),
    startQuoteUsdPrice: start.quoteUsdPrice,
    endQuoteUsdPrice: end.quoteUsdPrice,
  };
}
