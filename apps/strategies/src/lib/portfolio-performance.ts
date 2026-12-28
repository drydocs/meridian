import { FixedPointDecimal } from "@meridian/strategies";
import type { AssetSymbol } from "@meridian/strategies";

/** Key of the USD entry in {@link ValuationSnapshot.values}. */
export const USD_UNIT = "USD";

/**
 * The fields of a stored valuation snapshot that the performance chart reads,
 * as described in #1782. Replace with that issue's type once it is merged.
 */
export interface ValuationSnapshot {
  readonly runId: string;
  /** ISO-8601 instant at which the value was recorded. */
  readonly timestamp: string;
  /** Total value of the run per unit, as fixed-point decimal strings. */
  readonly values: Readonly<Record<string, string>>;
  /** USD per unit of each asset at `timestamp`, as decimal strings. */
  readonly prices: Readonly<Record<string, string>>;
}

export interface PerformancePoint {
  readonly timestampMs: number;
  readonly quoteValue: FixedPointDecimal;
  readonly usdValue: FixedPointDecimal;
  /** Runs included in the totals at this point. */
  readonly runCount: number;
}

export type PortfolioPerformance =
  | { readonly kind: "series"; readonly points: readonly PerformancePoint[] }
  | {
      /** A snapshot has neither the needed value nor a price to derive it. */
      readonly kind: "unvalued-snapshot";
      readonly runId: string;
      readonly timestamp: string;
    };

interface RunValue {
  readonly quoteValue: FixedPointDecimal;
  readonly usdValue: FixedPointDecimal;
}

/**
 * Reads a snapshot's recorded values, converting a missing unit only with the
 * price stored in the same snapshot.
 */
function valueSnapshot(
  snapshot: ValuationSnapshot,
  quoteAsset: AssetSymbol
): RunValue | null {
  const quote = snapshot.values[quoteAsset];
  const usd = snapshot.values[USD_UNIT];
  const quoteValue =
    quote === undefined ? null : FixedPointDecimal.fromString(quote);
  const usdValue = usd === undefined ? null : FixedPointDecimal.fromString(usd);
  if (quoteValue !== null && usdValue !== null) return { quoteValue, usdValue };

  const storedPrice = snapshot.prices[quoteAsset];
  if (storedPrice === undefined) return null;
  const price = FixedPointDecimal.fromString(storedPrice);
  if (price.toStroops() <= 0n) return null;
  if (quoteValue !== null) {
    return { quoteValue, usdValue: quoteValue.mul(price) };
  }
  if (usdValue !== null) return { quoteValue: usdValue.div(price), usdValue };
  return null;
}

/**
 * Combines the snapshots of every run into one series in time order, with one
 * point per distinct instant.
 *
 * A run counts from its first snapshot onwards and keeps its last recorded
 * value until its next snapshot. Totals therefore only ever contain recorded
 * values, and they step up when a new run joins the portfolio. The snapshots
 * are only read.
 */
export function buildPortfolioPerformance(
  snapshots: readonly ValuationSnapshot[],
  quoteAsset: AssetSymbol
): PortfolioPerformance {
  const ordered = snapshots
    .map((snapshot) => ({
      snapshot,
      timestampMs: Date.parse(snapshot.timestamp),
    }))
    .sort((left, right) => left.timestampMs - right.timestampMs);

  const latestByRun = new Map<string, RunValue>();
  const points: PerformancePoint[] = [];
  for (const [index, { snapshot, timestampMs }] of ordered.entries()) {
    const value = valueSnapshot(snapshot, quoteAsset);
    if (value === null) {
      return {
        kind: "unvalued-snapshot",
        runId: snapshot.runId,
        timestamp: snapshot.timestamp,
      };
    }
    latestByRun.set(snapshot.runId, value);
    // Wait for every snapshot of this instant before recording the total.
    if (ordered[index + 1]?.timestampMs === timestampMs) continue;

    let quoteValue = FixedPointDecimal.fromStroops(0n);
    let usdValue = FixedPointDecimal.fromStroops(0n);
    for (const run of latestByRun.values()) {
      quoteValue = quoteValue.add(run.quoteValue);
      usdValue = usdValue.add(run.usdValue);
    }
    points.push({
      timestampMs,
      quoteValue,
      usdValue,
      runCount: latestByRun.size,
    });
  }
  return { kind: "series", points };
}
