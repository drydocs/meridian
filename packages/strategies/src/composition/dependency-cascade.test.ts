import { describe, expect, it } from "vitest";

import { BuyAndHoldStrategy } from "../strategy";
import { FixedPointDecimal } from "../types";
import {
  DependencyCascadeError,
  simulateDependencyCascade,
  type DependencyCascade,
  type MemberDependencies,
  type MemberFailure,
} from "./dependency-cascade";
import { ComposedStrategy } from "./index";

const FULL: MemberFailure = { kind: "full" };
const fraction = (value: string): MemberFailure => ({
  kind: "fraction",
  fraction: FixedPointDecimal.fromString(value),
});

const composition = new ComposedStrategy(
  Object.entries({ a: "0.4", b: "0.3", c: "0.2", d: "0.1" }).map(
    ([id, allocation]) => ({
      id,
      strategy: new BuyAndHoldStrategy(),
      allocation: FixedPointDecimal.fromString(allocation),
      config: { asset: "USDC" },
    })
  )
);

const CHAIN: MemberDependencies = new Map([
  ["b", ["a"]],
  ["c", ["b"]],
]);
const DIAMOND: MemberDependencies = new Map([
  ["b", ["a"]],
  ["c", ["a"]],
  ["d", ["b", "c"]],
]);

const summary = ({ affected, totalLoss }: DependencyCascade) => ({
  affected: affected.map(
    ({ path, loss }) => `${path.join(">")} ${loss.toString()}`
  ),
  totalLoss: totalLoss.toString(),
});

function errorReason(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof DependencyCascadeError) return error.reason;
    throw error;
  }
  throw new Error("expected a DependencyCascadeError");
}

describe("simulateDependencyCascade", () => {
  it("fails every member along a chain and leaves the others out", () => {
    expect(
      summary(simulateDependencyCascade(composition, CHAIN, "a", FULL))
    ).toEqual({
      affected: ["a 0.4", "a>b 0.3", "a>b>c 0.2"],
      totalLoss: "0.9",
    });
  });

  it("does not propagate to the members the failed one depends on", () => {
    expect(
      summary(simulateDependencyCascade(composition, CHAIN, "b", FULL))
    ).toEqual({ affected: ["b 0.3", "b>c 0.2"], totalLoss: "0.5" });
  });

  it("applies a fractional loss to each member's allocation", () => {
    expect(
      summary(
        simulateDependencyCascade(composition, CHAIN, "a", fraction("0.25"))
      )
    ).toEqual({
      affected: ["a 0.1", "a>b 0.075", "a>b>c 0.05"],
      totalLoss: "0.225",
    });
  });

  it("counts a member reached twice through a diamond once", () => {
    expect(
      summary(
        simulateDependencyCascade(composition, DIAMOND, "a", fraction("0.5"))
      )
    ).toEqual({
      affected: ["a 0.2", "a>b 0.15", "a>c 0.1", "a>b>d 0.05"],
      totalLoss: "0.5",
    });
  });

  it("reports the shortest path when a member also depends directly", () => {
    const dependencies = new Map([
      ["b", ["a"]],
      ["c", ["b", "a"]],
    ]);
    expect(
      summary(simulateDependencyCascade(composition, dependencies, "a", FULL))
        .affected
    ).toEqual(["a 0.4", "a>b 0.3", "a>c 0.2"]);
  });

  it.each([
    ["with no dependents", CHAIN, "c", "c 0.2"],
    ["in an empty graph", new Map<string, string[]>(), "a", "a 0.4"],
  ])("returns only a failed member %s", (_label, graph, id, expected) => {
    expect(
      summary(simulateDependencyCascade(composition, graph, id, FULL)).affected
    ).toEqual([expected]);
  });

  it("treats a fraction of 1 as a full loss", () => {
    expect(
      summary(simulateDependencyCascade(composition, CHAIN, "a", fraction("1")))
    ).toEqual(
      summary(simulateDependencyCascade(composition, CHAIN, "a", FULL))
    );
  });

  it("does not depend on the order dependencies are listed in", () => {
    const reversed = new Map(
      [...DIAMOND].reverse().map(([id, ids]) => [id, [...ids].reverse()])
    );
    expect(
      summary(simulateDependencyCascade(composition, reversed, "a", FULL))
    ).toEqual(
      summary(simulateDependencyCascade(composition, DIAMOND, "a", FULL))
    );
  });

  it("terminates on a cycle", () => {
    const cycle = new Map([
      ["a", ["b"]],
      ["b", ["a"]],
    ]);
    expect(
      summary(simulateDependencyCascade(composition, cycle, "a", FULL)).affected
    ).toEqual(["a 0.4", "a>b 0.3"]);
  });

  it.each(["0", "-0.1", "1.0000001"])("rejects a loss of %s", (value) => {
    expect(
      errorReason(() =>
        simulateDependencyCascade(composition, CHAIN, "a", fraction(value))
      )
    ).toBe("invalid-loss-fraction");
  });

  it.each([
    ["the failed member", CHAIN, "missing"],
    ["a dependent", new Map([["missing", ["a"]]]), "a"],
    ["a dependency", new Map([["b", ["missing"]]]), "a"],
  ])("rejects an unknown id for %s", (_label, graph, id) => {
    expect(
      errorReason(() => simulateDependencyCascade(composition, graph, id, FULL))
    ).toBe("unknown-member");
  });
});
