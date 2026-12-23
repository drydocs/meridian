import type { Portfolio, PriceSet } from "./portfolio";
import { FixedPointDecimal, STROOPS_PER_UNIT } from "./types";
import type { AssetSymbol } from "./types";

const ZERO = FixedPointDecimal.fromStroops(0n);
const ONE = FixedPointDecimal.fromStroops(STROOPS_PER_UNIT);
const DEFAULT_QUOTE_ASSET: AssetSymbol = "USDC";

/**
 * Reason code describing why return aggregation failed.
 */
export type ReturnAggregationErrorReason =
  | "empty-run-id"
  | "duplicate-run-id"
  | "quote-asset-mismatch"
  | "missing-conversion-price"
  | "invalid-conversion-price";

export interface ReturnAggregationErrorDetails {
  readonly runId?: string;
  readonly sourceQuoteAsset?: AssetSymbol;
  readonly targetQuoteAsset?: AssetSymbol;
  readonly missingAsset?: AssetSymbol;
}

/**
 * Typed error raised when aggregating realized and unrealized returns across
 * simulation runs fails validation or quote-asset conversion.
 */
export class ReturnAggregationError extends Error {
  readonly reason: ReturnAggregationErrorReason;
  readonly runId?: string;
  readonly sourceQuoteAsset?: AssetSymbol;
  readonly targetQuoteAsset?: AssetSymbol;
  readonly missingAsset?: AssetSymbol;

  constructor(
    reason: ReturnAggregationErrorReason,
    message: string,
    details?: ReturnAggregationErrorDetails
  ) {
    super(message);
    this.name = "ReturnAggregationError";
    this.reason = reason;
    if (details?.runId !== undefined) {
      this.runId = details.runId;
    }
    if (details?.sourceQuoteAsset !== undefined) {
      this.sourceQuoteAsset = details.sourceQuoteAsset;
    }
    if (details?.targetQuoteAsset !== undefined) {
      this.targetQuoteAsset = details.targetQuoteAsset;
    }
    if (details?.missingAsset !== undefined) {
      this.missingAsset = details.missingAsset;
    }
    Object.setPrototypeOf(this, ReturnAggregationError.prototype);
  }
}

export function isReturnAggregationError(
  error: unknown
): error is ReturnAggregationError {
  return error instanceof ReturnAggregationError;
}

/**
 * Per-run realized and unrealized return figures in the run's quote asset.
 */
export interface RunPortfolioReturns {
  /** Unique, non-empty identifier for the simulation run. */
  readonly runId: string;
  /** Quote asset in which `realized` and `unrealized` are denominated. */
  readonly quoteAsset: AssetSymbol;
  /** Realized return for the run, in `quoteAsset` units. */
  readonly realized: FixedPointDecimal;
  /** Unrealized mark-to-market return for the run, in `quoteAsset` units. */
  readonly unrealized: FixedPointDecimal;
}

/**
 * Options controlling cross-run return aggregation.
 */
export interface AggregatePortfolioReturnsOptions {
  /**
   * Target quote asset for the aggregated portfolio view.
   * Defaults to the first run's `quoteAsset`, or `"USDC"` when `runs` is empty.
   */
  readonly targetQuoteAsset?: AssetSymbol | undefined;
  /**
   * Price table mapping each quote asset symbol to its positive unit price in
   * a common numeraire (e.g. USD). Required whenever any run's `quoteAsset`
   * differs from `targetQuoteAsset`.
   */
  readonly prices?: PriceSet | undefined;
}

/**
 * Traceable per-run return record included in {@link AggregatedPortfolioReturns}.
 */
export interface AggregatedRunReturn {
  readonly runId: string;
  /** Original quote asset of the run before any conversion. */
  readonly sourceQuoteAsset: AssetSymbol;
  /** Original realized amount in `sourceQuoteAsset` units. */
  readonly sourceRealized: FixedPointDecimal;
  /** Original unrealized amount in `sourceQuoteAsset` units. */
  readonly sourceUnrealized: FixedPointDecimal;
  /** Target quote asset of the aggregated view. */
  readonly quoteAsset: AssetSymbol;
  /** Realized amount denominated in `quoteAsset`. */
  readonly realized: FixedPointDecimal;
  /** Unrealized amount denominated in `quoteAsset`. */
  readonly unrealized: FixedPointDecimal;
  /** Combined return (`realized + unrealized`) denominated in `quoteAsset`. */
  readonly totalReturn: FixedPointDecimal;
  /** True when quote-asset conversion was applied to this run. */
  readonly converted: boolean;
  /**
   * Fixed-point rate (`sourcePrice / targetPrice`) used to convert from
   * `sourceQuoteAsset` to `quoteAsset`. Equals `1` when no conversion occurred.
   */
  readonly conversionRate: FixedPointDecimal;
}

/**
 * Combined portfolio return view across simulation runs.
 *
 * Every per-run `realized`, `unrealized`, and `totalReturn` sums exactly to
 * `totalRealized`, `totalUnrealized`, and `totalReturn` in fixed-point stroops.
 */
export interface AggregatedPortfolioReturns {
  /** Quote asset of all totals and normalized per-run amounts. */
  readonly quoteAsset: AssetSymbol;
  /** Total realized return across all runs, in `quoteAsset` units. */
  readonly totalRealized: FixedPointDecimal;
  /** Total unrealized return across all runs, in `quoteAsset` units. */
  readonly totalUnrealized: FixedPointDecimal;
  /** Combined return (`totalRealized + totalUnrealized`), in `quoteAsset` units. */
  readonly totalReturn: FixedPointDecimal;
  /** Number of aggregated runs. */
  readonly runCount: number;
  /** Per-run return breakdown in input order. */
  readonly runs: readonly AggregatedRunReturn[];
}

/**
 * Converts a fixed-point amount from `sourcePrice` units into `targetPrice`
 * units using exact bigint stroop arithmetic, truncating toward zero.
 */
function convertAmount(
  amount: FixedPointDecimal,
  sourcePriceStroops: bigint,
  targetPriceStroops: bigint
): FixedPointDecimal {
  return FixedPointDecimal.fromStroops(
    (amount.toStroops() * sourcePriceStroops) / targetPriceStroops
  );
}

function resolvePriceStroops(
  prices: PriceSet,
  asset: AssetSymbol,
  runId: string,
  sourceQuoteAsset: AssetSymbol,
  targetQuoteAsset: AssetSymbol
): bigint {
  const price = prices.get(asset);
  if (price === undefined) {
    throw new ReturnAggregationError(
      "missing-conversion-price",
      `cannot convert run "${runId}" from ${sourceQuoteAsset} to ${targetQuoteAsset}: missing price for ${asset}`,
      {
        runId,
        sourceQuoteAsset,
        targetQuoteAsset,
        missingAsset: asset,
      }
    );
  }
  const stroops = price.toStroops();
  if (stroops <= 0n) {
    throw new ReturnAggregationError(
      "invalid-conversion-price",
      `cannot convert run "${runId}" from ${sourceQuoteAsset} to ${targetQuoteAsset}: price for ${asset} must be positive`,
      {
        runId,
        sourceQuoteAsset,
        targetQuoteAsset,
        missingAsset: asset,
      }
    );
  }
  return stroops;
}

/**
 * Extracts a {@link RunPortfolioReturns} snapshot from a live {@link Portfolio}
 * evaluated at `prices`.
 */
export function extractRunPortfolioReturns(
  runId: string,
  portfolio: Portfolio,
  prices: PriceSet,
  quoteAsset: AssetSymbol = DEFAULT_QUOTE_ASSET
): RunPortfolioReturns {
  if (runId.trim().length === 0) {
    throw new ReturnAggregationError(
      "empty-run-id",
      "run id must be a non-empty string"
    );
  }
  return {
    runId,
    quoteAsset,
    realized: portfolio.realized,
    unrealized: portfolio.unrealized(prices),
  };
}

/**
 * Aggregates realized and unrealized returns across simulation runs into a
 * single portfolio view while keeping every run's contribution traceable.
 *
 * Runs sharing `targetQuoteAsset` are summed directly in fixed-point stroops.
 * Runs denominated in another quote asset are converted using `options.prices`
 * when supplied, or rejected with a typed {@link ReturnAggregationError}.
 *
 * @throws {ReturnAggregationError} for empty/duplicate run ids, mixed quote
 * assets without a price table, or missing/non-positive conversion prices.
 */
export function aggregatePortfolioReturns(
  runs: readonly RunPortfolioReturns[],
  options?: AggregatePortfolioReturnsOptions
): AggregatedPortfolioReturns {
  const targetQuoteAsset =
    options?.targetQuoteAsset ?? runs[0]?.quoteAsset ?? DEFAULT_QUOTE_ASSET;

  if (runs.length === 0) {
    return {
      quoteAsset: targetQuoteAsset,
      totalRealized: ZERO,
      totalUnrealized: ZERO,
      totalReturn: ZERO,
      runCount: 0,
      runs: [],
    };
  }

  const seenRunIds = new Set<string>();
  const breakdown: AggregatedRunReturn[] = [];
  let totalRealizedStroops = 0n;
  let totalUnrealizedStroops = 0n;

  for (const run of runs) {
    if (run.runId.trim().length === 0) {
      throw new ReturnAggregationError(
        "empty-run-id",
        "run id must be a non-empty string"
      );
    }
    if (seenRunIds.has(run.runId)) {
      throw new ReturnAggregationError(
        "duplicate-run-id",
        `duplicate run id "${run.runId}"`,
        { runId: run.runId }
      );
    }
    seenRunIds.add(run.runId);

    let realized = run.realized;
    let unrealized = run.unrealized;
    let converted = false;
    let conversionRate = ONE;

    if (run.quoteAsset !== targetQuoteAsset) {
      const prices = options?.prices;
      if (prices === undefined) {
        throw new ReturnAggregationError(
          "quote-asset-mismatch",
          `run "${run.runId}" uses quote asset ${run.quoteAsset}, which differs from target quote asset ${targetQuoteAsset}; provide a price table to convert`,
          {
            runId: run.runId,
            sourceQuoteAsset: run.quoteAsset,
            targetQuoteAsset,
          }
        );
      }

      const sourcePriceStroops = resolvePriceStroops(
        prices,
        run.quoteAsset,
        run.runId,
        run.quoteAsset,
        targetQuoteAsset
      );
      const targetPriceStroops = resolvePriceStroops(
        prices,
        targetQuoteAsset,
        run.runId,
        run.quoteAsset,
        targetQuoteAsset
      );

      realized = convertAmount(
        run.realized,
        sourcePriceStroops,
        targetPriceStroops
      );
      unrealized = convertAmount(
        run.unrealized,
        sourcePriceStroops,
        targetPriceStroops
      );
      converted = true;
      conversionRate = FixedPointDecimal.fromStroops(
        (sourcePriceStroops * STROOPS_PER_UNIT) / targetPriceStroops
      );
    }

    const totalReturn = realized.add(unrealized);
    totalRealizedStroops += realized.toStroops();
    totalUnrealizedStroops += unrealized.toStroops();

    breakdown.push({
      runId: run.runId,
      sourceQuoteAsset: run.quoteAsset,
      sourceRealized: run.realized,
      sourceUnrealized: run.unrealized,
      quoteAsset: targetQuoteAsset,
      realized,
      unrealized,
      totalReturn,
      converted,
      conversionRate,
    });
  }

  const totalRealized = FixedPointDecimal.fromStroops(totalRealizedStroops);
  const totalUnrealized = FixedPointDecimal.fromStroops(totalUnrealizedStroops);

  return {
    quoteAsset: targetQuoteAsset,
    totalRealized,
    totalUnrealized,
    totalReturn: totalRealized.add(totalUnrealized),
    runCount: breakdown.length,
    runs: breakdown,
  };
}
