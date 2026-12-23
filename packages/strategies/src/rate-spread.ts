import { Decimal } from "./decimal";

/** One market's rate for an asset, before fees. */
export interface MarketRateQuote {
  readonly asset: string;
  readonly market: string;
  readonly grossRate: Decimal;
  /**
   * Every fee the market applies, each in the same unit and over the same
   * period as `grossRate`. Empty when the market charges none.
   */
  readonly fees: readonly Decimal[];
}

export interface NetMarketRate extends MarketRateQuote {
  /** `grossRate - sum(fees)`, negative when the fees exceed the gross rate. */
  readonly netRate: Decimal;
}

export interface AssetRateSpread {
  readonly asset: string;
  /** The asset's markets, in the order they were quoted. */
  readonly markets: readonly NetMarketRate[];
  /**
   * Highest net rate minus the lowest, so 0 or higher. `null` when the asset
   * has a single market and there is nothing to compare, which is distinct
   * from a zero spread between markets whose net rates are equal.
   */
  readonly spread: Decimal | null;
}

/** `grossRate - sum(fees)`. Throws a `RangeError` on a negative fee. */
export function computeNetRate(
  grossRate: Decimal,
  fees: readonly Decimal[]
): Decimal {
  return fees.reduce((net, fee) => {
    if (fee.isNegative()) {
      throw new RangeError("Market fee cannot be negative");
    }
    return net.sub(fee);
  }, grossRate);
}

function netRateSpread(markets: readonly NetMarketRate[]): Decimal | null {
  if (markets.length < 2) {
    return null;
  }
  const rates = markets.map(({ netRate }) => netRate);
  const highest = rates.reduce((high, rate) => (rate.gt(high) ? rate : high));
  const lowest = rates.reduce((low, rate) => (rate.lt(low) ? rate : low));
  return highest.sub(lowest);
}

/**
 * Rate spread of each asset across its markets, net of each market's fees.
 *
 * Assets are returned in the order they are first quoted. Arithmetic is exact,
 * since `Decimal` subtraction never rounds. Throws a `RangeError` when a market
 * quotes the same asset twice, because a repeated quote would otherwise pass
 * for a second market.
 */
export function computeRateSpreads(
  quotes: readonly MarketRateQuote[]
): AssetRateSpread[] {
  const byAsset = new Map<string, Map<string, NetMarketRate>>();

  for (const quote of quotes) {
    const markets =
      byAsset.get(quote.asset) ?? new Map<string, NetMarketRate>();
    if (markets.has(quote.market)) {
      throw new RangeError(
        `Market ${quote.market} quotes ${quote.asset} more than once`
      );
    }
    markets.set(quote.market, {
      ...quote,
      netRate: computeNetRate(quote.grossRate, quote.fees),
    });
    byAsset.set(quote.asset, markets);
  }

  return [...byAsset].map(([asset, byMarket]) => {
    const markets = [...byMarket.values()];
    return { asset, markets, spread: netRateSpread(markets) };
  });
}
