import { Decimal } from "../decimal";

/**
 * Net asset exposure across composed members (#1783).
 *
 * The constraint engine limits aggregate exposure, but a composition does not
 * report what that exposure is per underlying asset: a user holding the same
 * asset through three members has to add it up by hand, and the correlated
 * concentration stays hidden. This module reports it directly.
 *
 * Conventions, matching correlation-matrix.ts and rate-trend.ts:
 * - Pure and deterministic: same members, same report. No clock, no I/O, no
 *   floating-point step; arithmetic is `Decimal` at scale 18 (or the widest
 *   input scale when larger).
 * - Assets and contributing members keep first-appearance (declaration)
 *   order, so the report lines up with the composition as declared.
 * - Allocations are signed: a short member nets against a long member in the
 *   same asset instead of inflating the reported exposure.
 * - A member must declare its underlying asset explicitly. The asset is never
 *   derived from a protocol or member name; a missing declaration is a typed
 *   error, not a silently skipped member.
 */

/** Scale used for exposure arithmetic, matching correlation-matrix. */
const EXPOSURE_SCALE = 18;

export interface MemberAllocation {
  /** Stable member id. Must be non-empty and unique. */
  readonly id: string;
  /**
   * Underlying asset this member's allocation is exposed to, declared by the
   * member (for example `"XLM"` or `"USDC"`). Required: `undefined`, `null`,
   * or a blank string is rejected with a typed error.
   */
  readonly underlyingAsset?: string | null | undefined;
  /**
   * The member's allocation, in the same unit for every member (a fraction
   * of composition capital, or a notional amount). Signed: negative is a
   * short allocation that nets against longs in the same asset.
   */
  readonly allocation: Decimal;
}

export interface ContributingMember {
  readonly id: string;
  /** The member's allocation, rescaled to the report's working scale. */
  readonly allocation: Decimal;
}

export interface AssetNetExposure {
  readonly asset: string;
  /** Signed sum of every contributing member's allocation. */
  readonly netExposure: Decimal;
  /**
   * `netExposure / totalExposure`. Exactly zero when the total is zero (for
   * example longs and shorts that cancel), where the share is undefined
   * rather than `NaN`.
   */
  readonly shareOfTotal: Decimal;
  /** Members exposed to this asset, in declaration order. */
  readonly contributingMembers: readonly ContributingMember[];
}

export interface NetExposureReport {
  /** Signed sum of every member allocation. */
  readonly totalExposure: Decimal;
  /** One entry per declared underlying asset, in first-appearance order. */
  readonly exposures: readonly AssetNetExposure[];
}

export type NetExposureErrorCode =
  "missing-underlying-asset" | "empty-id" | "duplicate-id";

/** Error thrown for every rejected report request, carrying a stable code. */
export class NetExposureError extends Error {
  readonly code: NetExposureErrorCode;
  /** The offending member id, when one can be named. */
  readonly memberId: string | undefined;

  constructor(code: NetExposureErrorCode, message: string, memberId?: string) {
    super(message);
    this.name = "NetExposureError";
    this.code = code;
    this.memberId = memberId;
    // Keeps `instanceof` working when the class is down-levelled by a bundler.
    Object.setPrototypeOf(this, NetExposureError.prototype);
  }
}

/**
 * Reports the net exposure of a composed strategy by underlying asset,
 * combining the allocation of every member.
 *
 * @throws {NetExposureError} with code `"missing-underlying-asset"` when a
 *   member does not declare its underlying asset, `"empty-id"` for a blank
 *   member id, and `"duplicate-id"` when two members share an id.
 */
export function netAssetExposure(
  members: readonly MemberAllocation[]
): NetExposureReport {
  const scale = members.reduce(
    (widest, member) => Math.max(widest, member.allocation.scale),
    EXPOSURE_SCALE
  );

  const seenIds = new Set<string>();
  const byAsset = new Map<
    string,
    { net: Decimal; contributors: ContributingMember[] }
  >();
  let totalExposure = Decimal.zero(scale);

  for (const member of members) {
    if (member.id.trim().length === 0) {
      throw new NetExposureError("empty-id", "member ids must be non-empty");
    }
    if (seenIds.has(member.id)) {
      throw new NetExposureError(
        "duplicate-id",
        `duplicate member id "${member.id}"`,
        member.id
      );
    }
    seenIds.add(member.id);

    const asset = member.underlyingAsset?.trim();
    if (asset === undefined || asset.length === 0) {
      throw new NetExposureError(
        "missing-underlying-asset",
        `member "${member.id}" does not declare its underlying asset`,
        member.id
      );
    }

    const allocation = member.allocation.rescale(scale);
    totalExposure = totalExposure.add(allocation);

    const entry = byAsset.get(asset);
    if (entry === undefined) {
      byAsset.set(asset, {
        net: allocation,
        contributors: [{ id: member.id, allocation }],
      });
    } else {
      entry.net = entry.net.add(allocation);
      entry.contributors.push({ id: member.id, allocation });
    }
  }

  const exposures: AssetNetExposure[] = [...byAsset.entries()].map(
    ([asset, entry]) => ({
      asset,
      netExposure: entry.net,
      shareOfTotal: totalExposure.isZero()
        ? Decimal.zero(scale)
        : entry.net.div(totalExposure),
      contributingMembers: entry.contributors,
    })
  );

  return { totalExposure, exposures };
}
