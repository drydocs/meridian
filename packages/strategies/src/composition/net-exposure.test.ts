import { describe, expect, it } from "vitest";

import { Decimal } from "../decimal";
import {
  netAssetExposure,
  NetExposureError,
  type MemberAllocation,
} from "./net-exposure";

const member = (
  id: string,
  underlyingAsset: string | undefined,
  allocation: string
): MemberAllocation => ({
  id,
  underlyingAsset,
  allocation: Decimal.fromString(allocation),
});

describe("netAssetExposure", () => {
  it("reports a single member as the whole exposure", () => {
    const report = netAssetExposure([member("a", "XLM", "0.4")]);

    expect(report.totalExposure.eq(Decimal.fromString("0.4"))).toBe(true);
    expect(report.exposures).toHaveLength(1);
    const [xlm] = report.exposures;
    expect(xlm!.asset).toBe("XLM");
    expect(xlm!.netExposure.eq(Decimal.fromString("0.4"))).toBe(true);
    expect(xlm!.shareOfTotal.eq(Decimal.one())).toBe(true);
    expect(xlm!.contributingMembers.map((entry) => entry.id)).toEqual(["a"]);
    expect(
      xlm!.contributingMembers[0]!.allocation.eq(Decimal.fromString("0.4"))
    ).toBe(true);
  });

  it("combines several members sharing one asset", () => {
    const report = netAssetExposure([
      member("a", "XLM", "0.3"),
      member("b", "XLM", "0.2"),
      member("c", "XLM", "0.1"),
    ]);

    expect(report.exposures).toHaveLength(1);
    const [xlm] = report.exposures;
    expect(xlm!.netExposure.eq(Decimal.fromString("0.6"))).toBe(true);
    expect(report.totalExposure.eq(Decimal.fromString("0.6"))).toBe(true);
    expect(xlm!.shareOfTotal.eq(Decimal.one())).toBe(true);
    expect(xlm!.contributingMembers.map((entry) => entry.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("breaks exposure down across several assets with shares of the total", () => {
    const report = netAssetExposure([
      member("a", "XLM", "0.3"),
      member("b", "USDC", "0.25"),
      member("c", "XLM", "0.2"),
      member("d", "EURC", "0.25"),
    ]);

    expect(report.totalExposure.eq(Decimal.one())).toBe(true);
    // First-appearance order, matching member declaration order.
    expect(report.exposures.map((entry) => entry.asset)).toEqual([
      "XLM",
      "USDC",
      "EURC",
    ]);

    const [xlm, usdc, eurc] = report.exposures;
    expect(xlm!.netExposure.eq(Decimal.fromString("0.5"))).toBe(true);
    expect(xlm!.shareOfTotal.eq(Decimal.fromString("0.5"))).toBe(true);
    expect(xlm!.contributingMembers.map((entry) => entry.id)).toEqual([
      "a",
      "c",
    ]);
    expect(usdc!.netExposure.eq(Decimal.fromString("0.25"))).toBe(true);
    expect(usdc!.shareOfTotal.eq(Decimal.fromString("0.25"))).toBe(true);
    expect(usdc!.contributingMembers.map((entry) => entry.id)).toEqual(["b"]);
    expect(eurc!.shareOfTotal.eq(Decimal.fromString("0.25"))).toBe(true);

    const shareSum = report.exposures.reduce(
      (sum, entry) => sum.add(entry.shareOfTotal),
      Decimal.zero(18)
    );
    expect(shareSum.eq(Decimal.one())).toBe(true);
  });

  it("nets a short member against longs in the same asset", () => {
    const report = netAssetExposure([
      member("long", "XLM", "0.5"),
      member("short", "XLM", "-0.2"),
      member("cash", "USDC", "0.7"),
    ]);

    const [xlm, usdc] = report.exposures;
    expect(xlm!.netExposure.eq(Decimal.fromString("0.3"))).toBe(true);
    expect(xlm!.shareOfTotal.eq(Decimal.fromString("0.3"))).toBe(true);
    expect(usdc!.shareOfTotal.eq(Decimal.fromString("0.7"))).toBe(true);
  });

  it("reports a zero share instead of NaN when the total cancels out", () => {
    const report = netAssetExposure([
      member("long", "XLM", "0.5"),
      member("short", "USDC", "-0.5"),
    ]);

    expect(report.totalExposure.isZero()).toBe(true);
    for (const entry of report.exposures) {
      expect(entry.shareOfTotal.isZero()).toBe(true);
    }
  });

  it("returns an empty report for no members", () => {
    const report = netAssetExposure([]);
    expect(report.totalExposure.isZero()).toBe(true);
    expect(report.exposures).toEqual([]);
  });

  it("throws a typed error when a member declares no underlying asset", () => {
    for (const missing of [undefined, null, "", "   "]) {
      let caught: unknown;
      try {
        netAssetExposure([
          member("a", "XLM", "0.5"),
          { id: "b", underlyingAsset: missing, allocation: Decimal.one() },
        ]);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(NetExposureError);
      expect((caught as NetExposureError).code).toBe(
        "missing-underlying-asset"
      );
      expect((caught as NetExposureError).memberId).toBe("b");
    }
  });

  it("rejects empty and duplicate member ids with typed errors", () => {
    expect(() => netAssetExposure([member(" ", "XLM", "1")])).toThrowError(
      NetExposureError
    );
    let caught: unknown;
    try {
      netAssetExposure([member("a", "XLM", "0.5"), member("a", "USDC", "0.5")]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(NetExposureError);
    expect((caught as NetExposureError).code).toBe("duplicate-id");
  });

  it("is pure: repeated calls agree and inputs are not mutated", () => {
    const members = [member("a", "XLM", "0.3"), member("b", "XLM", "0.2")];
    const first = netAssetExposure(members);
    const second = netAssetExposure(members);

    expect(first.exposures[0]!.netExposure.toString()).toBe(
      second.exposures[0]!.netExposure.toString()
    );
    expect(members[0]!.allocation.eq(Decimal.fromString("0.3"))).toBe(true);
    expect(members).toHaveLength(2);
  });
});
