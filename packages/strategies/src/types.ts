import { KNOWN_ASSET_SYMBOLS, type KnownAssetSymbol } from "./config";

export const STROOPS_PER_UNIT = 10_000_000n;

export class FixedPointDecimal {
  readonly #stroops: bigint;

  private constructor(stroops: bigint) {
    this.#stroops = stroops;
  }

  static fromStroops(stroops: bigint): FixedPointDecimal {
    return new FixedPointDecimal(stroops);
  }

  static fromString(value: string): FixedPointDecimal {
    const negative = value.startsWith("-");
    const absValue = negative ? value.slice(1) : value;
    const [whole = "0", frac = ""] = absValue.split(".");
    const fracPadded = frac.padEnd(7, "0").slice(0, 7);
    const stroops = BigInt(whole) * STROOPS_PER_UNIT + BigInt(fracPadded);
    return new FixedPointDecimal(negative ? -stroops : stroops);
  }

  toStroops(): bigint {
    return this.#stroops;
  }

  toString(): string {
    const negative = this.#stroops < 0n;
    const abs = negative ? -this.#stroops : this.#stroops;
    const whole = abs / STROOPS_PER_UNIT;
    const remainder = abs % STROOPS_PER_UNIT;
    const sign = negative ? "-" : "";
    if (remainder === 0n) return `${sign}${whole}`;
    const decimal = remainder.toString().padStart(7, "0").replace(/0+$/, "");
    return `${sign}${whole}.${decimal}`;
  }

  add(other: FixedPointDecimal): FixedPointDecimal {
    return new FixedPointDecimal(this.#stroops + other.#stroops);
  }

  sub(other: FixedPointDecimal): FixedPointDecimal {
    return new FixedPointDecimal(this.#stroops - other.#stroops);
  }

  /**
   * Multiplies two fixed-point values, e.g. 100 * 0.003 = 0.3.
   *
   * Truncates toward zero. `Decimal.mul` in this package defaults to half-up,
   * so a result computed through this type can differ by one stroop from the
   * same computation through `Decimal`.
   */
  mul(other: FixedPointDecimal): FixedPointDecimal {
    return new FixedPointDecimal(
      (this.#stroops * other.#stroops) / STROOPS_PER_UNIT
    );
  }

  /**
   * Divides this by other. Truncates toward zero, matching `mul`.
   *
   * @throws RangeError if other is zero.
   */
  div(other: FixedPointDecimal): FixedPointDecimal {
    if (other.#stroops === 0n) throw new RangeError("division by zero");
    return new FixedPointDecimal(
      (this.#stroops * STROOPS_PER_UNIT) / other.#stroops
    );
  }

  equals(other: FixedPointDecimal): boolean {
    return this.#stroops === other.#stroops;
  }

  compareTo(other: FixedPointDecimal): number {
    if (this.#stroops < other.#stroops) return -1;
    if (this.#stroops > other.#stroops) return 1;
    return 0;
  }
}

/** Assets the strategy engine can price; distinct from vault deposit assets. */
export type AssetSymbol = KnownAssetSymbol;

export type SimulationTimestamp = number;

export interface PriceFeed {
  getSpotPrice(
    asset: AssetSymbol,
    timestamp: SimulationTimestamp
  ): FixedPointDecimal;
}

export class UnknownAssetError extends Error {
  readonly asset: AssetSymbol;

  constructor(asset: AssetSymbol) {
    super(`Unknown asset: ${asset}`);
    this.name = "UnknownAssetError";
    this.asset = asset;
  }
}

export class TimestampOutOfRangeError extends Error {
  readonly timestamp: SimulationTimestamp;
  readonly minTimestamp: SimulationTimestamp | null;
  readonly maxTimestamp: SimulationTimestamp | null;

  constructor(
    timestamp: SimulationTimestamp,
    minTimestamp: SimulationTimestamp | null,
    maxTimestamp: SimulationTimestamp | null
  ) {
    const minStr =
      minTimestamp !== null
        ? new Date(minTimestamp).toISOString()
        : "unbounded";
    const maxStr =
      maxTimestamp !== null
        ? new Date(maxTimestamp).toISOString()
        : "unbounded";
    super(
      `Timestamp ${new Date(timestamp).toISOString()} outside available range [${minStr}, ${maxStr}]`
    );
    this.name = "TimestampOutOfRangeError";
    this.timestamp = timestamp;
    this.minTimestamp = minTimestamp;
    this.maxTimestamp = maxTimestamp;
  }
}

export function isUnknownAssetError(
  error: unknown
): error is UnknownAssetError {
  return error instanceof UnknownAssetError;
}

export function isTimestampOutOfRangeError(
  error: unknown
): error is TimestampOutOfRangeError {
  return error instanceof TimestampOutOfRangeError;
}

export interface BacktestPricePoint {
  timestamp: SimulationTimestamp;
  price: FixedPointDecimal;
}

export class PriceGapError extends Error {
  readonly timestamp: SimulationTimestamp;
  readonly before: BacktestPricePoint;
  readonly after: BacktestPricePoint;

  constructor(
    timestamp: SimulationTimestamp,
    before: BacktestPricePoint,
    after: BacktestPricePoint
  ) {
    const timeStr = new Date(timestamp).toISOString();
    const beforeStr = new Date(before.timestamp).toISOString();
    const afterStr = new Date(after.timestamp).toISOString();
    super(
      `Timestamp ${timeStr} falls into a gap between ${beforeStr} and ${afterStr}`
    );
    this.name = "PriceGapError";
    this.timestamp = timestamp;
    this.before = before;
    this.after = after;
  }
}

export function isPriceGapError(error: unknown): error is PriceGapError {
  return error instanceof PriceGapError;
}

/**
 * A periodic funding rate expressed in stroops-per-unit of notional per second.
 *
 * Sign convention:
 *   positive rate → longs pay shorts (short leg *receives* funding)
 *   negative rate → shorts pay longs (short leg *pays* funding)
 *
 * Stored as a FixedPointDecimal so arithmetic stays in integer stroops with
 * no floating-point rounding.  The rate itself is dimensionless (rate per
 * second); callers supply elapsed seconds as a bigint to keep the full
 * precision path integer-only end-to-end.
 */
export interface FundingRate {
  /** The per-second rate as a FixedPointDecimal (can be negative). */
  readonly ratePerSecond: FixedPointDecimal;
}

/**
 * The short leg a funding accrual is computed against. Named to avoid
 * colliding with the portfolio's own `Position`.
 *
 * `notional` is the absolute size of the position in the base asset,
 * expressed as a FixedPointDecimal (always ≥ 0).  The sign of any accrued
 * funding is determined by the FundingRate, not by this field.
 */
export interface FundingPosition {
  readonly notional: FixedPointDecimal;
}

/**
 * A point-in-time record of a simulation run's value, captured when the run
 * completed. Values and prices are stored as fixed-point strings so the
 * snapshot round-trips through JSON storage without losing precision.
 */
export interface ValuationSnapshot {
  /** Identifier of the run that produced this snapshot. */
  runId: string;
  /** ISO-8601 timestamp of when the snapshot was recorded. */
  timestamp: string;
  /** Value of the run in each unit, keyed by unit/asset symbol. */
  values: Record<string, string>;
  /** Price table used to compute the values, keyed by asset symbol. */
  prices: Record<string, string>;
}

const FIXED_POINT_STRING_PATTERN = /^-?\d+(\.\d{1,7})?$/;

function isFixedPointString(value: unknown): value is string {
  return typeof value === "string" && FIXED_POINT_STRING_PATTERN.test(value);
}

function isKnownAssetSymbol(value: string): value is AssetSymbol {
  return Object.prototype.hasOwnProperty.call(KNOWN_ASSET_SYMBOLS, value);
}

function parseFixedPointRecord(
  input: unknown,
  requireKnownAssets: boolean
): Record<string, string> | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (requireKnownAssets && !isKnownAssetSymbol(key)) return null;
    if (!isFixedPointString(value)) return null;
    result[key] = value;
  }
  return result;
}

/** Serializes a snapshot to a JSON string suitable for storage. */
export function serializeValuationSnapshot(snapshot: ValuationSnapshot): string {
  return JSON.stringify({
    runId: snapshot.runId,
    timestamp: snapshot.timestamp,
    values: snapshot.values,
    prices: snapshot.prices,
  });
}

/**
 * Parses a serialized snapshot, validating fixed-point strings and known
 * asset symbols. Returns null on malformed input.
 */
export function parseValuationSnapshot(
  input: string
): ValuationSnapshot | null {
  let raw: unknown;
  try {
    raw = JSON.parse(input);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const { runId, timestamp, values, prices } = record;
  if (typeof runId !== "string" || runId.length === 0) return null;
  if (typeof timestamp !== "string" || Number.isNaN(Date.parse(timestamp))) {
    return null;
  }
  const parsedValues = parseFixedPointRecord(values, false);
  if (parsedValues === null) return null;
  const parsedPrices = parseFixedPointRecord(prices, true);
  if (parsedPrices === null) return null;
  return {
    runId,
    timestamp,
    values: parsedValues,
    prices: parsedPrices,
  };
}
