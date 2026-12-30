import { FixedPointDecimal } from "../types";
import type { AssetSymbol } from "../types";
import { allocateCapital } from "./capital-allocation";

/**
 * Net exposure of a composition by underlying asset (#1783).
 *
 * The same asset can be held through several members at once, and no single
 * member shows the combined position. This report adds the member allocations
 * up per asset and names the members behind each total.
 *
 * Allocations are signed: a negative allocation is a short and offsets a long
 * in the same asset. Amounts are added in stroops, so the contributions of an
 * asset always sum exactly to its net exposure.
 */

export type NetExposureErrorReason =
  "missing-underlying-asset" | "empty-id" | "duplicate-id";

export class NetExposureError extends Error {
  readonly reason: NetExposureErrorReason;
  /** The offending member's id, exactly as it was supplied. */
  readonly memberId: string;

  constructor(
    reason: NetExposureErrorReason,
    memberId: string,
    message: string
  ) {
    super(message);
    this.name = "NetExposureError";
    this.reason = reason;
    this.memberId = memberId;
  }
}

export interface MemberExposure {
  /** Stable member id. Must be non-empty and unique within the composition. */
  readonly id: string;
  /**
   * The member's allocation, as a capital amount or as a fraction of the
   * composition, in the same unit for every member. Negative for a short.
   */
  readonly allocation: FixedPointDecimal;
  /**
   * The asset the member is exposed to. Declared by the member and never
   * inferred from its id or protocol; leaving it out is an error.
   */
  readonly underlyingAsset?: AssetSymbol | undefined;
}

export interface ExposureContribution {
  readonly memberId: string;
  readonly amount: FixedPointDecimal;
}

export interface AssetNetExposure {
  readonly asset: AssetSymbol;
  /** Signed sum of the contributing members' allocations. */
  readonly netExposure: FixedPointDecimal;
  /**
   * The size of this asset's net exposure as a fraction of the sizes of all
   * the net exposures, from 0 to 1. Shares sum exactly to 1, or are all zero
   * when every asset nets to zero.
   */
  readonly share: FixedPointDecimal;
  /** Contributing members, ordered by member id. */
  readonly members: readonly ExposureContribution[];
}

/**
 * Report the net exposure of each underlying asset across `members`.
 *
 * The result is ordered by asset, so it does not depend on the order in which
 * members are declared. An empty composition returns an empty report.
 *
 * @throws {NetExposureError} for a member without a declared underlying asset
 * or with an empty or duplicate id.
 */
export function netExposureByAsset(
  members: readonly MemberExposure[]
): readonly AssetNetExposure[] {
  const seenIds = new Set<string>();
  const byAsset = new Map<AssetSymbol, ExposureContribution[]>();

  for (const { id, allocation, underlyingAsset } of members) {
    if (id.trim().length === 0) {
      throw new NetExposureError(
        "empty-id",
        id,
        "member ids must be non-empty"
      );
    }
    if (seenIds.has(id)) {
      throw new NetExposureError(
        "duplicate-id",
        id,
        `duplicate member id "${id}"`
      );
    }
    seenIds.add(id);

    if (underlyingAsset === undefined || underlyingAsset.trim().length === 0) {
      throw new NetExposureError(
        "missing-underlying-asset",
        id,
        `member "${id}" does not declare its underlying asset`
      );
    }

    const contributions = byAsset.get(underlyingAsset) ?? [];
    contributions.push({ memberId: id, amount: allocation });
    byAsset.set(underlyingAsset, contributions);
  }

  const totals = [...byAsset]
    .sort(([left], [right]) => compareText(left, right))
    .map(([asset, contributions]) => ({
      asset,
      net: contributions.reduce(
        (sum, { amount }) => sum + amount.toStroops(),
        0n
      ),
      members: contributions.sort((left, right) =>
        compareText(left.memberId, right.memberId)
      ),
    }));

  const shares = sharesOf(totals.map(({ asset, net }) => ({ asset, net })));

  return totals.map(({ asset, net, members: contributing }, index) => ({
    asset,
    netExposure: FixedPointDecimal.fromStroops(net),
    share: shares[index]!,
    members: contributing,
  }));
}

/** Largest-remainder split of 1 by exposure size, so shares leave no dust. */
function sharesOf(
  totals: readonly { readonly asset: AssetSymbol; readonly net: bigint }[]
): readonly FixedPointDecimal[] {
  if (totals.every(({ net }) => net === 0n)) {
    return totals.map(() => FixedPointDecimal.fromStroops(0n));
  }
  return allocateCapital(
    FixedPointDecimal.fromString("1"),
    totals.map(({ asset, net }) => ({
      id: asset,
      weight: FixedPointDecimal.fromStroops(net < 0n ? -net : net),
    }))
  ).map(({ amount }) => amount);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
