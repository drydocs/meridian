import { FixedPointDecimal, STROOPS_PER_UNIT } from "../types";
import type { ComposedStrategy } from "./index";

/**
 * Failure cascade through dependent composition members (#1785).
 *
 * A member that relies on a failed member fails with it. Dependencies carry no
 * weight of their own, so the failed fraction passes unchanged along a path
 * and each member loses that fraction of its own allocation. A member reached
 * by several paths fails once, so its loss is never counted twice.
 */

/** Maps a member id to the ids of the members it directly depends on. */
export type MemberDependencies = ReadonlyMap<string, readonly string[]>;

export type MemberFailure =
  | { readonly kind: "full" }
  /** `fraction` is the share of the member's capital lost, in (0, 1]. */
  | { readonly kind: "fraction"; readonly fraction: FixedPointDecimal };

export interface AffectedMember {
  readonly id: string;
  /** Loss as a fraction of the whole composition's capital. */
  readonly loss: FixedPointDecimal;
  /** Shortest chain of ids from the failed member to this one, inclusive. */
  readonly path: readonly string[];
}

export interface DependencyCascade {
  /** The failed member first, then dependents by distance from it. */
  readonly affected: readonly AffectedMember[];
  /** Sum of the affected members' losses. */
  readonly totalLoss: FixedPointDecimal;
}

export type DependencyCascadeErrorReason =
  "unknown-member" | "invalid-loss-fraction";

export class DependencyCascadeError extends Error {
  readonly reason: DependencyCascadeErrorReason;

  constructor(reason: DependencyCascadeErrorReason, message: string) {
    super(message);
    this.name = "DependencyCascadeError";
    this.reason = reason;
  }
}

/**
 * Simulates `failedMemberId` failing and returns every member it takes down.
 *
 * Pure and deterministic: neither input is modified, and equally short paths
 * resolve by member declaration order, not by the order of `dependencies`.
 *
 * @throws {DependencyCascadeError} for a loss fraction outside (0, 1], or when
 * the failed member or any id in `dependencies` is not in the composition.
 */
export function simulateDependencyCascade(
  composition: Pick<ComposedStrategy, "memberAllocations">,
  dependencies: MemberDependencies,
  failedMemberId: string,
  failure: MemberFailure
): DependencyCascade {
  const fraction = lossFraction(failure);
  const members = composition.memberAllocations;
  const allocations = new Map(
    members.map(({ id, allocation }) => [id, allocation])
  );

  // A misspelled id would otherwise drop a dependent and understate the loss.
  for (const id of [
    failedMemberId,
    ...[...dependencies].flatMap(([member, relied]) => [member, ...relied]),
  ]) {
    if (!allocations.has(id)) {
      throw new DependencyCascadeError(
        "unknown-member",
        `member "${id}" is not part of the composition`
      );
    }
  }

  const paths = new Map<string, readonly string[]>([
    [failedMemberId, [failedMemberId]],
  ]);
  // A Map iterates entries added during the loop, so this is breadth-first.
  for (const [failedId, path] of paths) {
    for (const { id } of members) {
      if (!paths.has(id) && dependencies.get(id)?.includes(failedId)) {
        paths.set(id, [...path, id]);
      }
    }
  }

  const affected = [...paths].map(([id, path]) => ({
    id,
    loss: allocations.get(id)!.mul(fraction),
    path,
  }));
  return {
    affected,
    totalLoss: affected.reduce(
      (total, { loss }) => total.add(loss),
      FixedPointDecimal.fromStroops(0n)
    ),
  };
}

function lossFraction(failure: MemberFailure): FixedPointDecimal {
  if (failure.kind === "full") {
    return FixedPointDecimal.fromStroops(STROOPS_PER_UNIT);
  }
  const stroops = failure.fraction.toStroops();
  if (stroops <= 0n || stroops > STROOPS_PER_UNIT) {
    throw new DependencyCascadeError(
      "invalid-loss-fraction",
      `loss fraction must be greater than 0 and at most 1, got ${failure.fraction}`
    );
  }
  return failure.fraction;
}
