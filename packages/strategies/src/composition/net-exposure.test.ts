import { describe, expect, it } from "vitest";

import { FixedPointDecimal } from "../types";
import type { AssetSymbol } from "../types";
import {
  netExposureByAsset,
  NetExposureError,
  type AssetNetExposure,
  type MemberExposure,
} from "./net-exposure";

const member = (
  id: string,
  allocation: string,
  underlyingAsset?: AssetSymbol
): MemberExposure => ({
  id,
  allocation: FixedPointDecimal.fromString(allocation),
  underlyingAsset,
});

const plain = (report: readonly AssetNetExposure[]) =>
  report.map(({ asset, netExposure, share, members }) => ({
    asset,
    net: netExposure.toString(),
    share: share.toString(),
    members: members.map((entry) => [entry.memberId, entry.amount.toString()]),
  }));

const amount = (value: string): string =>
  FixedPointDecimal.fromString(value).toString();

const errorFrom = (members: readonly MemberExposure[]): NetExposureError => {
  try {
    netExposureByAsset(members);
  } catch (error) {
    if (error instanceof NetExposureError) return error;
    throw error;
  }
  throw new Error("expected a NetExposureError");
};

describe("netExposureByAsset", () => {
  it("reports a single member as the whole exposure", () => {
    expect(plain(netExposureByAsset([member("a", "250", "XLM")]))).toEqual([
      {
        asset: "XLM",
        net: amount("250"),
        share: amount("1"),
        members: [["a", amount("250")]],
      },
    ]);
  });

  it("adds up several members that share an asset", () => {
    const report = netExposureByAsset([
      member("a", "100.0000001", "XLM"),
      member("b", "50", "XLM"),
      member("c", "25", "XLM"),
    ]);

    expect(plain(report)).toEqual([
      {
        asset: "XLM",
        net: amount("175.0000001"),
        share: amount("1"),
        members: [
          ["a", amount("100.0000001")],
          ["b", amount("50")],
          ["c", amount("25")],
        ],
      },
    ]);
  });

  it("breaks the exposure down across several assets", () => {
    const report = netExposureByAsset([
      member("a", "50", "XLM"),
      member("b", "25", "USDC"),
      member("c", "25", "XLM"),
    ]);

    expect(plain(report)).toEqual([
      {
        asset: "USDC",
        net: amount("25"),
        share: amount("0.25"),
        members: [["b", amount("25")]],
      },
      {
        asset: "XLM",
        net: amount("75"),
        share: amount("0.75"),
        members: [
          ["a", amount("50")],
          ["c", amount("25")],
        ],
      },
    ]);
  });

  it("offsets a short against a long in the same asset", () => {
    const [usdc, xlm] = netExposureByAsset([
      member("long", "100", "XLM"),
      member("short", "-160", "XLM"),
      member("cash", "20", "USDC"),
    ]);

    expect(xlm!.netExposure.toString()).toBe(amount("-60"));
    expect(xlm!.share.toString()).toBe(amount("0.75"));
    expect(xlm!.members).toHaveLength(2);
    expect(usdc!.share.toString()).toBe(amount("0.25"));
  });

  it("reports zero shares when every asset nets to zero", () => {
    const [xlm] = netExposureByAsset([
      member("long", "100", "XLM"),
      member("short", "-100", "XLM"),
    ]);

    expect(xlm!.netExposure.toStroops()).toBe(0n);
    expect(xlm!.share.toStroops()).toBe(0n);
    expect(xlm!.members).toHaveLength(2);
  });

  it("returns shares that sum exactly to one", () => {
    const report = netExposureByAsset([
      member("a", "1", "XLM"),
      member("b", "1", "USDC"),
      member("c", "1", "BTC"),
    ]);

    expect(
      report.reduce((total, entry) => total + entry.share.toStroops(), 0n)
    ).toBe(FixedPointDecimal.fromString("1").toStroops());
  });

  it("does not depend on declaration order or change its input", () => {
    const members = Object.freeze([
      member("c", "3", "XLM"),
      member("a", "1", "USDC"),
      member("b", "2", "XLM"),
    ]);

    expect(plain(netExposureByAsset([...members].reverse()))).toEqual(
      plain(netExposureByAsset(members))
    );
    expect(members.map(({ id }) => id)).toEqual(["c", "a", "b"]);
  });

  it("returns an empty report for an empty composition", () => {
    expect(netExposureByAsset([])).toEqual([]);
  });

  it("rejects a member that does not declare its asset", () => {
    const error = errorFrom([member("a", "1", "XLM"), member("vault", "1")]);

    expect(error.reason).toBe("missing-underlying-asset");
    expect(error.memberId).toBe("vault");
    expect(error.message).toContain('"vault"');
  });

  it("rejects empty and duplicate member ids", () => {
    expect(errorFrom([member(" ", "1", "XLM")]).reason).toBe("empty-id");
    expect(
      errorFrom([member("a", "1", "XLM"), member("a", "2", "USDC")]).reason
    ).toBe("duplicate-id");
  });
});
