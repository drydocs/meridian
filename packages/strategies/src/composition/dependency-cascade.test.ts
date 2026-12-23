import { describe, expect, it } from "vitest";
import {
  ComposedStrategy,
  DependencyCascadeError,
  FixedPointDecimal,
  isDependencyCascadeError,
  simulateDependencyCascade,
} from "../index";
import type {
  CascadeStrategyView,
  ComposedStrategyMember,
  MemberDependency,
  Strategy,
} from "../index";

const D = (value: string) => FixedPointDecimal.fromString(value);

function noopStrategy(name: string): Strategy<null> {
  return {
    name,
    init: () => undefined,
    step: () => undefined,
    rebalance: () => [],
    close: () => [],
  };
}

function member(
  id: string,
  allocation: string,
  dependsOn?: readonly MemberDependency[]
): ComposedStrategyMember<null> {
  return {
    id,
    strategy: noopStrategy(id),
    allocation: D(allocation),
    config: null,
    ...(dependsOn === undefined ? {} : { dependsOn }),
  };
}

describe("simulateDependencyCascade", () => {
  it("returns only the failed member when it has no dependents", () => {
    const strategy = new ComposedStrategy([
      member("vault-a", "0.4"),
      member("vault-b", "0.35"),
      member("vault-c", "0.25", ["vault-b"]),
    ]);

    const fullResult = simulateDependencyCascade(strategy, "vault-a", {
      kind: "full",
    });
    expect(fullResult.failedMemberId).toBe("vault-a");
    expect(fullResult.initialLossFraction.toString()).toBe("1");
    expect(fullResult.affectedMembers).toHaveLength(1);
    expect(fullResult.affectedMembers[0]!.memberId).toBe("vault-a");
    expect(fullResult.affectedMembers[0]!.allocation.toString()).toBe("0.4");
    expect(fullResult.affectedMembers[0]!.lossFraction.toString()).toBe("1");
    expect(fullResult.affectedMembers[0]!.loss.toString()).toBe("0.4");
    expect(fullResult.affectedMembers[0]!.path).toEqual(["vault-a"]);
    expect(fullResult.affectedMembers[0]!.paths).toEqual([["vault-a"]]);
    expect(fullResult.totalLoss.toString()).toBe("0.4");

    const leafFractional = simulateDependencyCascade(strategy, "vault-c", {
      kind: "fraction",
      fraction: D("0.5"),
    });
    expect(leafFractional.affectedMembers).toHaveLength(1);
    expect(leafFractional.affectedMembers[0]!.memberId).toBe("vault-c");
    expect(leafFractional.affectedMembers[0]!.lossFraction.toString()).toBe(
      "0.5"
    );
    expect(leafFractional.affectedMembers[0]!.loss.toString()).toBe("0.125");
    expect(leafFractional.affectedMembers[0]!.path).toEqual(["vault-c"]);
    expect(leafFractional.totalLoss.toString()).toBe("0.125");
  });

  it("propagates full and fractional loss through a linear dependency chain", () => {
    // Chain: base -> mid -> top
    const strategy = new ComposedStrategy([
      member("base", "0.5"),
      member("mid", "0.3", ["base"]),
      member("top", "0.2", ["mid"]),
    ]);

    const full = simulateDependencyCascade(strategy, "base", { kind: "full" });
    expect(full.affectedMembers.map((m) => m.memberId)).toEqual([
      "base",
      "mid",
      "top",
    ]);
    expect(full.affectedMembers.map((m) => m.lossFraction.toString())).toEqual([
      "1",
      "1",
      "1",
    ]);
    expect(full.affectedMembers.map((m) => m.loss.toString())).toEqual([
      "0.5",
      "0.3",
      "0.2",
    ]);
    expect(full.affectedMembers.map((m) => m.path)).toEqual([
      ["base"],
      ["base", "mid"],
      ["base", "mid", "top"],
    ]);
    expect(full.totalLoss.toString()).toBe("1");

    // Fractional failure on base propagates proportionally along the chain
    const partial = simulateDependencyCascade(strategy, "base", {
      kind: "fraction",
      fraction: D("0.4"),
    });
    expect(
      partial.affectedMembers.map((m) => m.lossFraction.toString())
    ).toEqual(["0.4", "0.4", "0.4"]);
    expect(partial.affectedMembers.map((m) => m.loss.toString())).toEqual([
      "0.2",
      "0.12",
      "0.08",
    ]);
    expect(partial.totalLoss.toString()).toBe("0.4");

    // Failure starting mid-chain does not affect upstream `base`
    const midFailure = simulateDependencyCascade(strategy, "mid", {
      kind: "fraction",
      fraction: D("0.5"),
    });
    expect(midFailure.affectedMembers.map((m) => m.memberId)).toEqual([
      "mid",
      "top",
    ]);
    expect(midFailure.affectedMembers.map((m) => m.path)).toEqual([
      ["mid"],
      ["mid", "top"],
    ]);
    expect(midFailure.totalLoss.toString()).toBe("0.25");
  });

  it("applies fractional exposure shares proportionally along a chain", () => {
    // base (0.4) -> mid (0.4, 50% exposed to base) -> top (0.2, 50% exposed to mid)
    const strategy = new ComposedStrategy([
      member("base", "0.4"),
      member("mid", "0.4", [{ memberId: "base", share: D("0.5") }]),
      member("top", "0.2", [{ memberId: "mid", share: D("0.5") }]),
    ]);

    const result = simulateDependencyCascade(strategy, "base", {
      kind: "fraction",
      fraction: D("0.8"),
    });

    expect(result.affectedMembers.map((m) => m.memberId)).toEqual([
      "base",
      "mid",
      "top",
    ]);
    // 0.8 -> 0.4 -> 0.2
    expect(
      result.affectedMembers.map((m) => m.lossFraction.toString())
    ).toEqual(["0.8", "0.4", "0.2"]);
    // losses: 0.4*0.8 = 0.32, 0.4*0.4 = 0.16, 0.2*0.2 = 0.04 => total 0.52
    expect(result.affectedMembers.map((m) => m.loss.toString())).toEqual([
      "0.32",
      "0.16",
      "0.04",
    ]);
    expect(result.totalLoss.toString()).toBe("0.52");
  });

  it("handles a diamond dependency graph without double-counting and tracks all causal paths", () => {
    // Diamond: root -> left, root -> right, left -> sink, right -> sink
    const strategy = new ComposedStrategy([
      member("root", "0.25"),
      member("right", "0.25", ["root"]),
      member("left", "0.25", ["root"]),
      member("sink", "0.25", ["right", "left"]),
    ]);

    const result = simulateDependencyCascade(strategy, "root", {
      kind: "fraction",
      fraction: D("0.5"),
    });

    expect(result.affectedMembers).toHaveLength(4);
    expect(result.affectedMembers.map((m) => m.memberId)).toEqual([
      "root",
      "right",
      "left",
      "sink",
    ]);

    const sink = result.affectedMembers[3]!;
    expect(sink.memberId).toBe("sink");
    expect(sink.lossFraction.toString()).toBe("0.5");
    expect(sink.loss.toString()).toBe("0.125");
    // Ties on equal loss fraction and path length break lexicographically: left < right
    expect(sink.path).toEqual(["root", "left", "sink"]);
    expect(sink.paths).toEqual([
      ["root", "left", "sink"],
      ["root", "right", "sink"],
    ]);
    expect(result.totalLoss.toString()).toBe("0.5");
  });

  it("handles an asymmetric diamond and combines weighted explicit shares accurately", () => {
    // Weighted diamond:
    // root (0.2) -> branch-a (0.3, share 0.5)
    // root (0.2) -> branch-b (0.2, full)
    // sink (0.3) -> 60% branch-a, 40% branch-b
    const weightedDiamond = new ComposedStrategy([
      member("root", "0.2"),
      member("branch-a", "0.3", [{ memberId: "root", share: D("0.5") }]),
      member("branch-b", "0.2", ["root"]),
      member("sink", "0.3", [
        { memberId: "branch-a", share: D("0.6") },
        { memberId: "branch-b", share: D("0.4") },
      ]),
    ]);

    const weighted = simulateDependencyCascade(weightedDiamond, "root", {
      kind: "fraction",
      fraction: D("0.5"),
    });

    const branchA = weighted.affectedMembers.find(
      (m) => m.memberId === "branch-a"
    )!;
    const branchB = weighted.affectedMembers.find(
      (m) => m.memberId === "branch-b"
    )!;
    const sink = weighted.affectedMembers.find((m) => m.memberId === "sink")!;

    expect(branchA.lossFraction.toString()).toBe("0.25");
    expect(branchB.lossFraction.toString()).toBe("0.5");
    // 0.25 * 0.6 + 0.5 * 0.4 = 0.15 + 0.20 = 0.35; branch-b contributes more (0.20 > 0.15)
    expect(sink.lossFraction.toString()).toBe("0.35");
    expect(sink.path).toEqual(["root", "branch-b", "sink"]);
    expect(sink.paths).toEqual([
      ["root", "branch-a", "sink"],
      ["root", "branch-b", "sink"],
    ]);
    // totalLoss = 0.2*0.5 + 0.3*0.25 + 0.2*0.5 + 0.3*0.35 = 0.1 + 0.075 + 0.1 + 0.105 = 0.38
    expect(weighted.totalLoss.toString()).toBe("0.38");

    // Asymmetric unweighted diamond: root -> a -> b -> sink AND root -> sink
    const asymmetric = new ComposedStrategy([
      member("root", "0.25"),
      member("a", "0.25", ["root"]),
      member("b", "0.25", ["a"]),
      member("sink", "0.25", ["b", "root"]),
    ]);
    const asymResult = simulateDependencyCascade(asymmetric, "root", {
      kind: "full",
    });
    const asymSink = asymResult.affectedMembers.find(
      (m) => m.memberId === "sink"
    )!;
    // Shorter path ["root", "sink"] wins as primary path over ["root", "a", "b", "sink"]
    expect(asymSink.path).toEqual(["root", "sink"]);
    expect(asymSink.paths).toEqual([
      ["root", "sink"],
      ["root", "a", "b", "sink"],
    ]);
  });

  it("omits downstream members when fractional propagation truncates to zero stroops", () => {
    const strategy = new ComposedStrategy([
      member("base", "0.5"),
      member("tiny-dep", "0.5", [{ memberId: "base", share: D("0.0000001") }]),
    ]);

    const result = simulateDependencyCascade(strategy, "base", {
      kind: "fraction",
      fraction: D("0.0000001"),
    });
    // 1 stroop * 1 stroop / 10_000_000 = 0 stroops => tiny-dep suffers 0 loss
    expect(result.affectedMembers.map((m) => m.memberId)).toEqual(["base"]);
  });

  it("ignores unaffected branches in a multi-dependency node", () => {
    const strategy = new ComposedStrategy([
      member("a", "0.3"),
      member("b", "0.3"),
      member("c", "0.4", [
        { memberId: "a", share: D("0.5") },
        { memberId: "b", share: D("0.5") },
      ]),
    ]);

    const result = simulateDependencyCascade(strategy, "a", {
      kind: "full",
    });
    expect(result.affectedMembers.map((m) => m.memberId)).toEqual(["a", "c"]);
    expect(result.affectedMembers[1]!.lossFraction.toString()).toBe("0.5");
    expect(result.affectedMembers[1]!.path).toEqual(["a", "c"]);
    expect(result.totalLoss.toString()).toBe("0.5");
  });

  it("rejects invalid loss fractions with a typed error", () => {
    const strategy = new ComposedStrategy([
      member("a", "0.5"),
      member("b", "0.5", ["a"]),
    ]);

    for (const bad of ["0", "-0.1", "1.0000001", "2"]) {
      let caught: unknown;
      try {
        simulateDependencyCascade(strategy, "a", {
          kind: "fraction",
          fraction: D(bad),
        });
      } catch (error) {
        caught = error;
      }
      expect(isDependencyCascadeError(caught)).toBe(true);
      expect(caught).toBeInstanceOf(DependencyCascadeError);
      if (isDependencyCascadeError(caught)) {
        expect(caught.reason).toBe("invalid-loss-fraction");
        expect(caught.fraction?.toString()).toBe(bad);
      }
    }
    expect(isDependencyCascadeError(new Error("other"))).toBe(false);
  });

  it("rejects unknown members, duplicate dependencies, invalid shares, and cycles", () => {
    const strategy = new ComposedStrategy([
      member("a", "0.5"),
      member("b", "0.5", ["a"]),
    ]);

    // Unknown failed member
    try {
      simulateDependencyCascade(strategy, "missing", { kind: "full" });
      expect.unreachable("expected unknown-member error");
    } catch (error) {
      expect(isDependencyCascadeError(error)).toBe(true);
      if (isDependencyCascadeError(error)) {
        expect(error.reason).toBe("unknown-member");
        expect(error.memberId).toBe("missing");
      }
    }

    // Unknown dependency in ComposedStrategy constructor
    try {
      new ComposedStrategy([member("a", "0.5"), member("b", "0.5", ["ghost"])]);
      expect.unreachable("expected unknown-member error");
    } catch (error) {
      expect(isDependencyCascadeError(error)).toBe(true);
      if (isDependencyCascadeError(error)) {
        expect(error.reason).toBe("unknown-member");
        expect(error.memberId).toBe("b");
        expect(error.dependencyId).toBe("ghost");
      }
    }

    // Duplicate dependency
    try {
      new ComposedStrategy([
        member("a", "0.5"),
        member("b", "0.5", ["a", "a"]),
      ]);
      expect.unreachable("expected duplicate-dependency error");
    } catch (error) {
      expect(isDependencyCascadeError(error)).toBe(true);
      if (isDependencyCascadeError(error)) {
        expect(error.reason).toBe("duplicate-dependency");
        expect(error.dependencyId).toBe("a");
      }
    }

    // Invalid dependency share (<= 0, > 1, and sum > 1)
    for (const badShare of ["0", "-0.5", "1.1"]) {
      try {
        new ComposedStrategy([
          member("a", "0.5"),
          member("b", "0.5", [{ memberId: "a", share: D(badShare) }]),
        ]);
        expect.unreachable("expected invalid-dependency-share error");
      } catch (error) {
        expect(isDependencyCascadeError(error)).toBe(true);
        if (isDependencyCascadeError(error)) {
          expect(error.reason).toBe("invalid-dependency-share");
        }
      }
    }

    try {
      new ComposedStrategy([
        member("a", "0.3"),
        member("b", "0.3"),
        member("c", "0.4", [
          { memberId: "a", share: D("0.7") },
          { memberId: "b", share: D("0.5") },
        ]),
      ]);
      expect.unreachable("expected share sum > 1 error");
    } catch (error) {
      expect(isDependencyCascadeError(error)).toBe(true);
      if (isDependencyCascadeError(error)) {
        expect(error.reason).toBe("invalid-dependency-share");
        expect(error.memberId).toBe("c");
      }
    }

    // Self-cycle and multi-node cycle
    try {
      new ComposedStrategy([member("a", "1", ["a"])]);
      expect.unreachable("expected cycle-detected error");
    } catch (error) {
      expect(isDependencyCascadeError(error)).toBe(true);
      if (isDependencyCascadeError(error)) {
        expect(error.reason).toBe("cycle-detected");
        expect(error.cycle).toEqual(["a", "a"]);
      }
    }

    try {
      new ComposedStrategy([
        member("a", "0.34", ["c"]),
        member("b", "0.33", ["a"]),
        member("c", "0.33", ["b"]),
      ]);
      expect.unreachable("expected cycle-detected error");
    } catch (error) {
      expect(isDependencyCascadeError(error)).toBe(true);
      if (isDependencyCascadeError(error)) {
        expect(error.reason).toBe("cycle-detected");
        expect(error.cycle).toEqual(["a", "c", "b", "a"]);
      }
    }
  });

  it("validates custom CascadeStrategyView inputs and caps explicit share sums defensively", () => {
    const unknownKeyView: CascadeStrategyView = {
      memberAllocations: [{ id: "a", allocation: D("1") }],
      memberDependencies: new Map([["ghost", []]]),
    };
    expect(() =>
      simulateDependencyCascade(unknownKeyView, "a", { kind: "full" })
    ).toThrow(DependencyCascadeError);

    const unknownDepView: CascadeStrategyView = {
      memberAllocations: [{ id: "a", allocation: D("1") }],
      memberDependencies: new Map([
        ["a", [{ memberId: "ghost", share: D("1"), explicitShare: false }]],
      ]),
    };
    expect(() =>
      simulateDependencyCascade(unknownDepView, "a", { kind: "full" })
    ).toThrow(DependencyCascadeError);

    // Defensive cap when a custom view bypasses buildMemberDependencyMap with explicit shares > 1
    const overAllocatedSharesView: CascadeStrategyView = {
      memberAllocations: [
        { id: "root", allocation: D("0.2") },
        { id: "b", allocation: D("0.3") },
        { id: "c", allocation: D("0.3") },
        { id: "sink", allocation: D("0.2") },
      ],
      memberDependencies: new Map([
        ["root", []],
        ["b", [{ memberId: "root", share: D("1"), explicitShare: false }]],
        ["c", [{ memberId: "root", share: D("1"), explicitShare: false }]],
        [
          "sink",
          [
            { memberId: "b", share: D("0.8"), explicitShare: true },
            { memberId: "c", share: D("0.8"), explicitShare: true },
          ],
        ],
      ]),
    };
    const capped = simulateDependencyCascade(overAllocatedSharesView, "root", {
      kind: "full",
    });
    const cappedSink = capped.affectedMembers.find(
      (m) => m.memberId === "sink"
    )!;
    expect(cappedSink.lossFraction.toString()).toBe("1");
  });

  it("is deterministic and free of side effects across repeated runs", () => {
    const strategy = new ComposedStrategy([
      member("root", "0.25"),
      member("mid-a", "0.25", ["root"]),
      member("mid-b", "0.25", ["root"]),
      member("leaf", "0.25", ["mid-a", "mid-b"]),
    ]);

    const first = simulateDependencyCascade(strategy, "root", {
      kind: "fraction",
      fraction: D("0.6"),
    });
    const second = simulateDependencyCascade(strategy, "root", {
      kind: "fraction",
      fraction: D("0.6"),
    });

    expect(first.totalLoss.equals(second.totalLoss)).toBe(true);
    expect(
      first.affectedMembers.map((m) => ({
        id: m.memberId,
        lossFraction: m.lossFraction.toString(),
        loss: m.loss.toString(),
        path: m.path,
        paths: m.paths,
      }))
    ).toEqual(
      second.affectedMembers.map((m) => ({
        id: m.memberId,
        lossFraction: m.lossFraction.toString(),
        loss: m.loss.toString(),
        path: m.path,
        paths: m.paths,
      }))
    );
  });
});
