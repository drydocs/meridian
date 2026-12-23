import {
  FixedPointDecimal,
  UnknownAssetError,
  TimestampOutOfRangeError,
  PriceGapError,
  StaleCarryForwardError,
} from "./types";
import type {
  AssetSymbol,
  PriceFeed,
  SimulationTimestamp,
  BacktestPricePoint,
} from "./types";

export type { BacktestPricePoint };

export interface BacktestPriceFeedOptions {
  strict?: boolean;
  maxCarryForwardMs?: number;
}

export class StaticPriceFeed implements PriceFeed {
  readonly #prices: Map<AssetSymbol, FixedPointDecimal>;

  constructor(prices: Map<AssetSymbol, FixedPointDecimal>) {
    this.#prices = new Map(prices);
  }

  getSpotPrice(
    asset: AssetSymbol,
    _timestamp: SimulationTimestamp
  ): FixedPointDecimal {
    void _timestamp;
    const price = this.#prices.get(asset);
    if (!price) {
      throw new UnknownAssetError(asset);
    }
    return price;
  }

  static create(
    prices: Partial<Record<AssetSymbol, string | FixedPointDecimal>>
  ): StaticPriceFeed {
    const map = new Map<AssetSymbol, FixedPointDecimal>();
    for (const [asset, value] of Object.entries(prices)) {
      const price =
        value instanceof FixedPointDecimal
          ? value
          : FixedPointDecimal.fromString(value);
      map.set(asset as AssetSymbol, price);
    }
    return new StaticPriceFeed(map);
  }
}

export class BacktestPriceFeed implements PriceFeed {
  readonly #data: Map<AssetSymbol, BacktestPricePoint[]>;
  readonly #strict: boolean;
  readonly #maxCarryForwardMs: number | undefined;
  #carriedForwardLookups = 0;

  constructor(
    data: Map<AssetSymbol, BacktestPricePoint[]>,
    options?: BacktestPriceFeedOptions
  ) {
    this.#data = new Map();
    this.#strict = Boolean(options?.strict);
    this.#maxCarryForwardMs = options?.maxCarryForwardMs;
    if (
      this.#maxCarryForwardMs !== undefined &&
      (!Number.isSafeInteger(this.#maxCarryForwardMs) ||
        this.#maxCarryForwardMs < 0)
    ) {
      throw new RangeError(
        "maxCarryForwardMs must be a non-negative safe integer"
      );
    }
    for (const [asset, points] of data.entries()) {
      const sorted = [...points].sort((a, b) => a.timestamp - b.timestamp);
      this.#data.set(asset, sorted);
    }
  }

  getSpotPrice(
    asset: AssetSymbol,
    timestamp: SimulationTimestamp
  ): FixedPointDecimal {
    const points = this.#data.get(asset);
    if (!points || points.length === 0) {
      throw new UnknownAssetError(asset);
    }

    // At this point, points has at least one element
    const first = points[0]!;
    const last = points[points.length - 1]!;

    if (timestamp < first.timestamp) {
      throw new TimestampOutOfRangeError(
        timestamp,
        first.timestamp,
        last.timestamp
      );
    }

    if (timestamp > last.timestamp) {
      throw new TimestampOutOfRangeError(
        timestamp,
        first.timestamp,
        last.timestamp
      );
    }

    let left = 0;
    let right = points.length - 1;
    while (left <= right) {
      const mid = Math.floor((left + right) / 2);
      const midPoint = points[mid]!;
      if (midPoint.timestamp === timestamp) {
        return midPoint.price;
      }
      if (midPoint.timestamp < timestamp) {
        left = mid + 1;
      } else {
        right = mid - 1;
      }
    }

    if (this.#strict) {
      throw new PriceGapError(timestamp, points[right]!, points[left]!);
    }

    const observationAgeMs = timestamp - points[right]!.timestamp;
    if (
      this.#maxCarryForwardMs !== undefined &&
      observationAgeMs > this.#maxCarryForwardMs
    ) {
      throw new StaleCarryForwardError(
        timestamp,
        this.#maxCarryForwardMs,
        observationAgeMs
      );
    }

    this.#carriedForwardLookups += 1;
    return points[right]!.price;
  }

  get carriedForwardLookups(): number {
    return this.#carriedForwardLookups;
  }

  static create(
    data: Partial<
      Record<
        AssetSymbol,
        Array<{
          timestamp: SimulationTimestamp;
          price: string | FixedPointDecimal;
        }>
      >
    >,
    options?: BacktestPriceFeedOptions
  ): BacktestPriceFeed {
    const map = new Map<AssetSymbol, BacktestPricePoint[]>();
    for (const [asset, points] of Object.entries(data)) {
      map.set(
        asset as AssetSymbol,
        points.map((p) => ({
          timestamp: p.timestamp,
          price:
            p.price instanceof FixedPointDecimal
              ? p.price
              : FixedPointDecimal.fromString(p.price),
        }))
      );
    }
    return new BacktestPriceFeed(map, options);
  }

  getAvailableRange(
    asset: AssetSymbol
  ): { min: SimulationTimestamp; max: SimulationTimestamp } | null {
    const points = this.#data.get(asset);
    if (!points || points.length === 0) return null;
    return {
      min: points[0]!.timestamp,
      max: points[points.length - 1]!.timestamp,
    };
  }
}
