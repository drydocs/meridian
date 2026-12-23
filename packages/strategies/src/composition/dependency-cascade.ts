import { FixedPointDecimal, STROOPS_PER_UNIT } from "../types";

const ONE = FixedPointDecimal.fromStroops(STROOPS_PER_UNIT);

/**
 * Dependency declaration on a composed strategy member.
 *
 * A plain string declares a full dependency (`share = 1`) on that member id.
 * An object form lets a member declare a proportional exposure `share` in
 * `(0, 1]` to a specific upstream dependency.
 */
export type MemberDependency =
  | string
  | {
      readonly memberId: string;
      readonly share?: FixedPointDecimal | undefined;
    };

/** Normalized dependency edge stored on a validated composition. */
export interface NormalizedMemberDependency {
  readonly memberId: string;
  /** Exposure share in `(0, 1]`. Equals `1` when not explicitly specified. */
  readonly share: FixedPointDecimal;
  /** True when the caller provided an explicit `share` on this dependency. */
  readonly explicitShare: boolean;
}

/** Failure mode supplied to {@link simulateDependencyCascade}. */
export type FailureMode =
  | { readonly kind: "full" }
  | {
      readonly kind: "fraction";
      /** Fraction of value lost by the failed member, in `(0, 1]`. */
      readonly fraction: FixedPointDecimal;
    };

export type DependencyCascadeErrorReason =
  | "unknown-member"
  | "duplicate-dependency"
  | "invalid-dependency-share"
  | "cycle-detected"
  | "invalid-loss-fraction";

export interface DependencyCascadeErrorDetails {
  readonly memberId?: string;
  readonly dependencyId?: string;
  readonly cycle?: readonly string[];
  readonly fraction?: FixedPointDecimal;
}

/**
 * Typed error raised for invalid member dependency graphs or invalid failure
 * cascade simulation inputs.
 */
export class DependencyCascadeError extends Error {
  readonly reason: DependencyCascadeErrorReason;
  readonly memberId?: string;
  readonly dependencyId?: string;
  readonly cycle?: readonly string[];
  readonly fraction?: FixedPointDecimal;

  constructor(
    reason: DependencyCascadeErrorReason,
    message: string,
    details?: DependencyCascadeErrorDetails
  ) {
    super(message);
    this.name = "DependencyCascadeError";
    this.reason = reason;
    if (details?.memberId !== undefined) {
      this.memberId = details.memberId;
    }
    if (details?.dependencyId !== undefined) {
      this.dependencyId = details.dependencyId;
    }
    if (details?.cycle !== undefined) {
      this.cycle = details.cycle;
    }
    if (details?.fraction !== undefined) {
      this.fraction = details.fraction;
    }
    Object.setPrototypeOf(this, DependencyCascadeError.prototype);
  }
}

export function isDependencyCascadeError(
  error: unknown
): error is DependencyCascadeError {
  return error instanceof DependencyCascadeError;
}

/**
 * Structural view of a composed strategy required by
 * {@link simulateDependencyCascade}. `ComposedStrategy` satisfies this
 * interface directly.
 */
export interface CascadeStrategyView {
  readonly memberAllocations: readonly {
    readonly id: string;
    readonly allocation: FixedPointDecimal;
  }[];
  readonly memberDependencies: ReadonlyMap<
    string,
    readonly NormalizedMemberDependency[]
  >;
}

/** Loss and causal path report for one affected composed member. */
export interface AffectedMember {
  readonly memberId: string;
  /** Member's capital allocation weight in the composed strategy. */
  readonly allocation: FixedPointDecimal;
  /** Fraction of this member's value lost, in `(0, 1]`. */
  readonly lossFraction: FixedPointDecimal;
  /**
   * Member's composition-weighted loss (`allocation * lossFraction`),
   * truncated toward zero in fixed-point stroops.
   */
  readonly loss: FixedPointDecimal;
  /**
   * Primary causal path from the initially failed member to this member
   * (e.g. `["vault-a", "vault-b"]`).
   */
  readonly path: readonly string[];
  /**
   * All causal paths from the initially failed member to this member, in
   * deterministic order (shortest first, then lexicographical).
   */
  readonly paths: readonly (readonly string[])[];
}

/** Full deterministic output of {@link simulateDependencyCascade}. */
export interface CascadeSimulationResult {
  readonly failedMemberId: string;
  readonly failureMode: FailureMode;
  /** Initial loss fraction applied to `failedMemberId`, in `(0, 1]`. */
  readonly initialLossFraction: FixedPointDecimal;
  /**
   * All affected members, starting with `failedMemberId` followed by
   * downstream dependents in deterministic topological order.
   */
  readonly affectedMembers: readonly AffectedMember[];
  /**
   * Total composition loss fraction across all affected members; equals the
   * exact fixed-point sum of `affectedMembers[i].loss`.
   */
  readonly totalLoss: FixedPointDecimal;
}

function comparePaths(
  left: readonly string[],
  right: readonly string[]
): number {
  if (left.length !== right.length) {
    return left.length - right.length;
  }
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!;
    const b = right[i]!;
    if (a !== b) {
      return a < b ? -1 : 1;
    }
  }
  return 0;
}

function validateAcyclic(
  memberIds: readonly string[],
  dependencies: ReadonlyMap<string, readonly NormalizedMemberDependency[]>
): void {
  // 0 = unvisited, 1 = visiting (on active DFS stack), 2 = visited
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const stackIndex = new Map<string, number>();

  const visit = (node: string): void => {
    state.set(node, 1);
    stackIndex.set(node, stack.length);
    stack.push(node);

    const deps = dependencies.get(node) ?? [];
    for (const dep of deps) {
      const depState = state.get(dep.memberId) ?? 0;
      if (depState === 1) {
        const startIdx = stackIndex.get(dep.memberId)!;
        const cycle = [...stack.slice(startIdx), dep.memberId];
        throw new DependencyCascadeError(
          "cycle-detected",
          `dependency cycle detected: ${cycle.join(" -> ")}`,
          { cycle }
        );
      }
      if (depState === 0) {
        visit(dep.memberId);
      }
    }

    stack.pop();
    stackIndex.delete(node);
    state.set(node, 2);
  };

  for (const id of memberIds) {
    if ((state.get(id) ?? 0) === 0) {
      visit(id);
    }
  }
}

/**
 * Validates and normalizes member dependency declarations into an immutable
 * adjacency map (`memberId -> dependencies`). Rejects unknown members,
 * duplicate dependencies, invalid shares, and dependency cycles.
 */
export function buildMemberDependencyMap(
  members: readonly {
    readonly id: string;
    readonly dependsOn?: readonly MemberDependency[] | undefined;
  }[]
): ReadonlyMap<string, readonly NormalizedMemberDependency[]> {
  const memberIds = members.map((member) => member.id);
  const validIds = new Set(memberIds);
  const result = new Map<string, readonly NormalizedMemberDependency[]>();

  for (const member of members) {
    const declared = member.dependsOn ?? [];
    const seenDeps = new Set<string>();
    const normalized: NormalizedMemberDependency[] = [];
    let explicitShareSum = 0n;
    let allExplicit = declared.length > 0;

    for (const entry of declared) {
      const depId = typeof entry === "string" ? entry : entry.memberId;
      const explicitShare =
        typeof entry !== "string" && entry.share !== undefined;
      const share = explicitShare ? entry.share! : ONE;

      if (!validIds.has(depId)) {
        throw new DependencyCascadeError(
          "unknown-member",
          `member "${member.id}" depends on unknown member "${depId}"`,
          { memberId: member.id, dependencyId: depId }
        );
      }

      if (seenDeps.has(depId)) {
        throw new DependencyCascadeError(
          "duplicate-dependency",
          `member "${member.id}" declares duplicate dependency "${depId}"`,
          { memberId: member.id, dependencyId: depId }
        );
      }
      seenDeps.add(depId);

      const shareStroops = share.toStroops();
      if (shareStroops <= 0n || shareStroops > STROOPS_PER_UNIT) {
        throw new DependencyCascadeError(
          "invalid-dependency-share",
          `dependency share from "${member.id}" to "${depId}" must be in (0, 1], got ${share.toString()}`,
          { memberId: member.id, dependencyId: depId, fraction: share }
        );
      }

      if (explicitShare) {
        explicitShareSum += shareStroops;
      } else {
        allExplicit = false;
      }

      normalized.push({
        memberId: depId,
        share,
        explicitShare,
      });
    }

    if (allExplicit && explicitShareSum > STROOPS_PER_UNIT) {
      throw new DependencyCascadeError(
        "invalid-dependency-share",
        `explicit dependency shares for member "${member.id}" exceed 1 (sum is ${FixedPointDecimal.fromStroops(explicitShareSum).toString()})`,
        {
          memberId: member.id,
          fraction: FixedPointDecimal.fromStroops(explicitShareSum),
        }
      );
    }

    result.set(member.id, normalized);
  }

  validateAcyclic(memberIds, result);
  return result;
}

function resolveInitialLossFraction(failureMode: FailureMode): bigint {
  if (failureMode.kind === "full") {
    return STROOPS_PER_UNIT;
  }
  const stroops = failureMode.fraction.toStroops();
  if (stroops <= 0n || stroops > STROOPS_PER_UNIT) {
    throw new DependencyCascadeError(
      "invalid-loss-fraction",
      `failure loss fraction must be in (0, 1], got ${failureMode.fraction.toString()}`,
      { fraction: failureMode.fraction }
    );
  }
  return stroops;
}

/**
 * Pure, deterministic simulation of a member failure cascading through a
 * composed strategy's dependency graph.
 *
 * - If `failedMemberId` has no dependents, only `failedMemberId` is returned.
 * - Along any dependency edge `u -> v` (`v` depends on `u`), loss propagates
 *   proportionally by `lossFraction(u) * share(v, u)`.
 * - When a member declares explicit shares on all of its dependencies, its
 *   loss fraction is the sum of incoming proportional contributions (capped
 *   at 1) and its primary causal path is the highest-contributing path.
 * - When a member has unweighted (full) dependencies, its loss fraction is the
 *   maximum propagated loss across incoming paths so shared upstream failures
 *   in diamond graphs are not double-counted, and its primary path is the
 *   dominant (shortest, then lexicographically first) causal path.
 *
 * @throws {DependencyCascadeError} when `failedMemberId` is unknown, the
 * failure loss fraction is outside `(0, 1]`, or the dependency graph is
 * invalid.
 */
export function simulateDependencyCascade(
  strategy: CascadeStrategyView,
  failedMemberId: string,
  failureMode: FailureMode
): CascadeSimulationResult {
  const initialLossStroops = resolveInitialLossFraction(failureMode);

  const memberOrder = new Map<string, number>();
  const allocationById = new Map<string, FixedPointDecimal>();
  for (let i = 0; i < strategy.memberAllocations.length; i += 1) {
    const entry = strategy.memberAllocations[i]!;
    memberOrder.set(entry.id, i);
    allocationById.set(entry.id, entry.allocation);
  }

  if (!allocationById.has(failedMemberId)) {
    throw new DependencyCascadeError(
      "unknown-member",
      `failed member "${failedMemberId}" is not part of the composed strategy`,
      { memberId: failedMemberId }
    );
  }

  const allMemberIds = strategy.memberAllocations.map((entry) => entry.id);
  for (const [memberId, deps] of strategy.memberDependencies) {
    if (!allocationById.has(memberId)) {
      throw new DependencyCascadeError(
        "unknown-member",
        `dependency graph references unknown member "${memberId}"`,
        { memberId }
      );
    }
    for (const dep of deps) {
      if (!allocationById.has(dep.memberId)) {
        throw new DependencyCascadeError(
          "unknown-member",
          `member "${memberId}" depends on unknown member "${dep.memberId}"`,
          { memberId, dependencyId: dep.memberId }
        );
      }
    }
  }
  validateAcyclic(allMemberIds, strategy.memberDependencies);

  // Build reverse adjacency: upstream member -> members that depend on it.
  const reverseAdj = new Map<string, string[]>();
  for (const id of allMemberIds) {
    reverseAdj.set(id, []);
  }
  for (const id of allMemberIds) {
    const deps = strategy.memberDependencies.get(id) ?? [];
    for (const dep of deps) {
      reverseAdj.get(dep.memberId)!.push(id);
    }
  }

  // Collect all nodes reachable downstream from `failedMemberId`.
  const reachable = new Set<string>([failedMemberId]);
  const queue: string[] = [failedMemberId];
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head]!;
    for (const dependent of reverseAdj.get(current) ?? []) {
      if (!reachable.has(dependent)) {
        reachable.add(dependent);
        queue.push(dependent);
      }
    }
  }

  // Compute in-degrees within the reachable downstream subgraph for Kahn's
  // topological sort so every upstream node in a diamond is processed before
  // any downstream join node.
  const inDegree = new Map<string, number>();
  for (const id of reachable) {
    inDegree.set(id, 0);
  }
  for (const id of reachable) {
    for (const dependent of reverseAdj.get(id) ?? []) {
      if (reachable.has(dependent)) {
        inDegree.set(dependent, inDegree.get(dependent)! + 1);
      }
    }
  }

  const ready: string[] = [];
  for (const [id, deg] of inDegree) {
    if (deg === 0) {
      ready.push(id);
    }
  }
  const sortByDeclarationOrder = (a: string, b: string) =>
    memberOrder.get(a)! - memberOrder.get(b)!;
  ready.sort(sortByDeclarationOrder);

  const topoOrder: string[] = [];
  while (ready.length > 0) {
    const current = ready.shift()!;
    topoOrder.push(current);
    for (const dependent of reverseAdj.get(current) ?? []) {
      if (!reachable.has(dependent)) continue;
      const nextDeg = inDegree.get(dependent)! - 1;
      inDegree.set(dependent, nextDeg);
      if (nextDeg === 0) {
        ready.push(dependent);
        ready.sort(sortByDeclarationOrder);
      }
    }
  }

  const lossFractionById = new Map<string, bigint>();
  const primaryPathById = new Map<string, readonly string[]>();
  const allPathsById = new Map<string, readonly (readonly string[])[]>();

  lossFractionById.set(failedMemberId, initialLossStroops);
  primaryPathById.set(failedMemberId, [failedMemberId]);
  allPathsById.set(failedMemberId, [[failedMemberId]]);

  for (const memberId of topoOrder) {
    if (memberId === failedMemberId) continue;

    const deps = strategy.memberDependencies.get(memberId) ?? [];
    const allExplicitShares =
      deps.length > 0 && deps.every((dep) => dep.explicitShare);

    const candidatePaths: (readonly string[])[] = [];
    let bestContribution = -1n;
    let bestPath: readonly string[] | undefined;
    let summedContribution = 0n;

    for (const dep of deps) {
      const upstreamLoss = lossFractionById.get(dep.memberId);
      if (upstreamLoss === undefined || upstreamLoss <= 0n) continue;

      const contribution =
        (upstreamLoss * dep.share.toStroops()) / STROOPS_PER_UNIT;
      if (contribution <= 0n) continue;

      const upstreamPaths = allPathsById.get(dep.memberId) ?? [];
      for (const upstreamPath of upstreamPaths) {
        candidatePaths.push([...upstreamPath, memberId]);
      }

      const depPrimaryPath = [...primaryPathById.get(dep.memberId)!, memberId];
      if (
        contribution > bestContribution ||
        (contribution === bestContribution &&
          bestPath !== undefined &&
          comparePaths(depPrimaryPath, bestPath) < 0)
      ) {
        bestContribution = contribution;
        bestPath = depPrimaryPath;
      }

      summedContribution += contribution;
    }

    if (bestPath === undefined) {
      continue;
    }

    const memberLossFraction = allExplicitShares
      ? summedContribution > STROOPS_PER_UNIT
        ? STROOPS_PER_UNIT
        : summedContribution
      : bestContribution;

    candidatePaths.sort(comparePaths);
    const uniquePaths: (readonly string[])[] = [];
    for (const p of candidatePaths) {
      const prev = uniquePaths[uniquePaths.length - 1];
      if (prev === undefined || comparePaths(prev, p) !== 0) {
        uniquePaths.push(p);
      }
    }

    lossFractionById.set(memberId, memberLossFraction);
    primaryPathById.set(memberId, bestPath);
    allPathsById.set(memberId, uniquePaths);
  }

  const affectedMembers: AffectedMember[] = [];
  let totalLossStroops = 0n;

  for (const memberId of topoOrder) {
    const lossFractionStroops = lossFractionById.get(memberId);
    if (lossFractionStroops === undefined || lossFractionStroops <= 0n) {
      continue;
    }

    const allocation = allocationById.get(memberId)!;
    const lossStroops =
      (allocation.toStroops() * lossFractionStroops) / STROOPS_PER_UNIT;
    totalLossStroops += lossStroops;

    affectedMembers.push({
      memberId,
      allocation,
      lossFraction: FixedPointDecimal.fromStroops(lossFractionStroops),
      loss: FixedPointDecimal.fromStroops(lossStroops),
      path: primaryPathById.get(memberId)!,
      paths: allPathsById.get(memberId)!,
    });
  }

  return {
    failedMemberId,
    failureMode,
    initialLossFraction: FixedPointDecimal.fromStroops(initialLossStroops),
    affectedMembers,
    totalLoss: FixedPointDecimal.fromStroops(totalLossStroops),
  };
}
