import { YEAR_MILLISECONDS } from "./accrual";
import type {
  StrategyContext,
  StrategyInitParams,
  VenueStrategy,
} from "./strategy";
import { FixedPointDecimal, STROOPS_PER_UNIT } from "./types";
import type { AssetSymbol } from "./types";
import { InvalidVenueOperationError } from "./venue";
import type {
  VenueId,
  VenueOrder,
  VenuePosition,
  VenueYieldRate,
} from "./venue";

const BPS_DENOMINATOR = 10_000n;
const YEAR_SECONDS = YEAR_MILLISECONDS / 1_000n;

export interface YieldVenueConfig {
  readonly asset: AssetSymbol;
  readonly venues: readonly VenueId[];
  readonly rebalanceBandBps: number;
  readonly venueRates: Readonly<Record<VenueId, VenueYieldRate>>;
}

function annualRateStroops(
  venueId: VenueId,
  venueRates: Readonly<Record<VenueId, VenueYieldRate>>
): bigint {
  if (!Object.prototype.hasOwnProperty.call(venueRates, venueId)) {
    throw new InvalidVenueOperationError(
      `unknown venue "${venueId}": no yield rate configured`
    );
  }
  const cfg = venueRates[venueId];
  if (!cfg || (cfg.annualRate === undefined && cfg.ratePerSecond === undefined)) {
    throw new InvalidVenueOperationError(
      `venue "${venueId}" has no annualRate or ratePerSecond configured`
    );
  }
  if (cfg.annualRate !== undefined) {
    return cfg.annualRate.toStroops();
  }
  return cfg.ratePerSecond!.toStroops() * YEAR_SECONDS;
}

/**
 * Yield-routing venue strategy.
 *
 * On the first tick, deploys all available cash to the configured venue with
 * the highest current annual rate. On each subsequent tick, moves principal to
 * the best venue only when its annual rate exceeds the current venue's rate by
 * at least `rebalanceBandBps`, harvesting accrued yield on withdrawal. On
 * `close`, withdraws all open venue positions.
 */
export class YieldVenueStrategy implements VenueStrategy<YieldVenueConfig> {
  readonly name = "yield-venue";
  #config: YieldVenueConfig | null = null;
  #currentVenue: VenueId | null = null;

  init(params: StrategyInitParams<YieldVenueConfig>): void {
    const { config } = params;
    if (config.venues.length === 0) {
      throw new InvalidVenueOperationError(
        "yield-venue requires at least one venue"
      );
    }
    if (
      !Number.isSafeInteger(config.rebalanceBandBps) ||
      config.rebalanceBandBps < 0
    ) {
      throw new InvalidVenueOperationError(
        "rebalanceBandBps must be a non-negative safe integer"
      );
    }
    for (const venueId of config.venues) {
      if (venueId.trim().length === 0) {
        throw new InvalidVenueOperationError("venueId must be a non-empty string");
      }
      annualRateStroops(venueId, config.venueRates);
    }
    this.#config = config;
    this.#currentVenue = null;
  }

  step(_context: StrategyContext): void {
    void _context;
  }

  rebalance(context: StrategyContext): readonly VenueOrder[] {
    if (this.#config === null) return [];
    const { asset, venues, rebalanceBandBps, venueRates } = this.#config;

    const best = this.#bestVenue(venues, venueRates);
    const openPosition = this.#activePosition(context, asset);

    if (!openPosition) {
      const cash = context.portfolio.cash.toStroops();
      if (cash <= 0n) return [];
      const price = context.market.prices.get(asset);
      if (!price || price.toStroops() <= 0n) return [];
      const amount = (cash * STROOPS_PER_UNIT) / price.toStroops();
      if (amount <= 0n) return [];
      this.#currentVenue = best.venueId;
      return [
        {
          kind: "deploy",
          venueId: best.venueId,
          asset,
          amount: FixedPointDecimal.fromStroops(amount),
          reason: "initial venue deployment",
        },
      ];
    }

    const currentVenueId = openPosition.venueId;
    this.#currentVenue = currentVenueId;

    if (best.venueId === currentVenueId) {
      return [];
    }

    const currentRate = annualRateStroops(currentVenueId, venueRates);
    const bandStroops =
      (BigInt(rebalanceBandBps) * STROOPS_PER_UNIT) / BPS_DENOMINATOR;
    if (best.rate - currentRate < bandStroops) {
      return [];
    }

    this.#currentVenue = best.venueId;
    return [
      {
        kind: "withdraw",
        venueId: currentVenueId,
        asset,
        reason: `rebalance from ${currentVenueId} to ${best.venueId}`,
      },
      {
        kind: "deploy",
        venueId: best.venueId,
        asset,
        amount: openPosition.deployedPrincipal,
        reason: `rebalance from ${currentVenueId} to ${best.venueId}`,
      },
    ];
  }

  close(context: StrategyContext): readonly VenueOrder[] {
    if (this.#config === null) return [];
    const { asset } = this.#config;
    const positions = this.#openPositions(context, asset);
    this.#currentVenue = null;
    return positions.map((pos) => ({
      kind: "withdraw" as const,
      venueId: pos.venueId,
      asset: pos.asset,
      reason: "unwind at run end",
    }));
  }

  #bestVenue(
    venues: readonly VenueId[],
    venueRates: Readonly<Record<VenueId, VenueYieldRate>>
  ): { venueId: VenueId; rate: bigint } {
    let bestVenueId = venues[0]!;
    let bestRate = annualRateStroops(bestVenueId, venueRates);
    for (let i = 1; i < venues.length; i += 1) {
      const candidateId = venues[i]!;
      const candidateRate = annualRateStroops(candidateId, venueRates);
      if (candidateRate > bestRate) {
        bestVenueId = candidateId;
        bestRate = candidateRate;
      }
    }
    return { venueId: bestVenueId, rate: bestRate };
  }

  #openPositions(
    context: StrategyContext,
    asset: AssetSymbol
  ): readonly VenuePosition[] {
    const all = context.venues?.venues() ?? context.portfolio.venues?.() ?? [];
    return all.filter(
      (p) => p.asset === asset && p.deployedPrincipal.toStroops() > 0n
    );
  }

  #activePosition(
    context: StrategyContext,
    asset: AssetSymbol
  ): VenuePosition | undefined {
    const positions = this.#openPositions(context, asset);
    if (positions.length === 0) return undefined;
    if (this.#currentVenue !== null) {
      const tracked = positions.find((p) => p.venueId === this.#currentVenue);
      if (tracked) return tracked;
    }
    return positions[0];
  }
}
