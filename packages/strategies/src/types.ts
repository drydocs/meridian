import type { KnownAssetSymbol } from "./config";
import { DEFAULT_DECIMAL_SCALE, Decimal } from "./decimal";

export const STROOPS_PER_UNIT = 10_000_000n;

const FIXED_POINT_SCALE = DEFAULT_DECIMAL_SCALE;

/** Thrown by `FixedPointDecimal.fromString` for input it cannot represent exactly. */
export class InvalidFixedPointStringError extends TypeError {
  readonly input: string;
  readonly reason: "non-numeric" | "excess-decimals";

  constructor(input: string, reason: "non-numeric" | "excess-decimals") {
    super(
      reason === "excess-decimals"
        ? `Cannot parse '${input}' as FixedPointDecimal: more than ${FIXED_POINT_SCALE} fractional digits`
        : `Cannot parse '${input}' as FixedPointDecimal: not a decimal number`
    );
    this.name = "InvalidFixedPointStringError";
    this.input = input;
    this.reason = reason;
  }
}

const FIXED_POINT_PATTERN = /^([+-]?)(\d+)(?:\.(\d+))?$/;

/**
 * Scale 7 (stroop) fixed-point value, a thin wrapper over `Decimal`.
 *
 * `mul` and `div` truncate toward zero, unlike `Decimal`'s half-up default, so
 * results can differ from the same computation through `Decimal` by one stroop.
 */
export class FixedPointDecimal {
  readonly #value: Decimal;

  private constructor(value: Decimal) {
    this.#value = value;
  }

  static fromStroops(stroops: bigint): FixedPointDecimal {
    return new FixedPointDecimal(new Decimal(stroops, FIXED_POINT_SCALE));
  }

  /**
   * Parses a plain decimal literal such as "-12.5".
   *
   * @throws InvalidFixedPointStringError for non-numeric text (including empty
   * strings, exponents and surrounding whitespace) and for more than 7
   * fractional digits. Excess digits are rejected, never truncated.
   */
  static fromString(value: string): FixedPointDecimal {
    const match = FIXED_POINT_PATTERN.exec(value);
    if (!match) throw new InvalidFixedPointStringError(value, "non-numeric");
    const frac = match[3] ?? "";
    if (frac.length > FIXED_POINT_SCALE) {
      throw new InvalidFixedPointStringError(value, "excess-decimals");
    }
    return new FixedPointDecimal(
      Decimal.fromString(
        `${match[1]}${match[2]}.${frac || "0"}`,
        FIXED_POINT_SCALE
      )
    );
  }

  toStroops(): bigint {
    return this.#value.raw;
  }

  toString(): string {
    const text = this.#value.toString();
    return text.includes(".") ? text.replace(/\.?0+$/, "") : text;
  }

  add(other: FixedPointDecimal): FixedPointDecimal {
    return new FixedPointDecimal(this.#value.add(other.#value));
  }

  sub(other: FixedPointDecimal): FixedPointDecimal {
    return new FixedPointDecimal(this.#value.sub(other.#value));
  }

  /**
   * Multiplies two fixed-point values, e.g. 100 * 0.003 = 0.3.
   * Truncates toward zero.
   */
  mul(other: FixedPointDecimal): FixedPointDecimal {
    return new FixedPointDecimal(this.#value.mul(other.#value, "trunc"));
  }

  /**
   * Divides this by other. Truncates toward zero, matching `mul`.
   *
   * @throws RangeError if other is zero.
   */
  div(other: FixedPointDecimal): FixedPointDecimal {
    if (other.#value.isZero()) throw new RangeError("division by zero");
    return new FixedPointDecimal(this.#value.div(other.#value, "trunc"));
  }

  equals(other: FixedPointDecimal): boolean {
    return this.#value.eq(other.#value);
  }

  compareTo(other: FixedPointDecimal): number {
    if (this.#value.lt(other.#value)) return -1;
    if (this.#value.gt(other.#value)) return 1;
    return 0;
  }
}

/**
 * Converts a `FixedPointDecimal` to a `Decimal`. Exact at scale 7; a finer
 * `scale` widens the result without changing its value.
 */
export function toDecimal(
  value: FixedPointDecimal,
  scale: number = DEFAULT_DECIMAL_SCALE
): Decimal {
  return Decimal.fromStroops(value.toStroops()).rescale(scale);
}

/** Converts a `Decimal` to a `FixedPointDecimal`, rounding half-up to scale 7. */
export function toFixedPoint(value: Decimal): FixedPointDecimal {
  return FixedPointDecimal.fromStroops(value.toStroops());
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
