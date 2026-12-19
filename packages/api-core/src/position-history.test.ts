import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@meridian/stellar-sdk-helpers", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>();
  return {
    ...actual,
    consoleLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    loadPositionSnapshotStore: vi.fn(() => ({})),
    getPositionHistory: vi.fn(async () => []),
  };
});

import {
  bucketPositionSnapshots,
  filterSnapshotsByAsset,
  handleGetPositionHistory,
} from "./position-history";
import { getPositionHistory } from "@meridian/stellar-sdk-helpers";
import type { PositionSnapshot } from "@meridian/stellar-sdk-helpers";

const PUBKEY = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

function usdcSnapshot(
  timestamp: number,
  value: number,
  earned = 0,
  vaultId = "meridian-usdc"
): PositionSnapshot {
  return {
    timestamp,
    vaults: [{ vaultId, protocol: "meridian", asset: "USDC", value, earned }],
  };
}

beforeEach(() => vi.clearAllMocks());

describe("handleGetPositionHistory", () => {
  it("rejects a malformed or missing public key with 400", async () => {
    expect((await handleGetPositionHistory("too-short")).status).toBe(400);
    expect((await handleGetPositionHistory(undefined)).status).toBe(400);
    expect(getPositionHistory).not.toHaveBeenCalled();
  });

  it("defaults to 30 days and returns USDC snapshots with totals", async () => {
    const snapshots = [usdcSnapshot(1, 2)];
    vi.mocked(getPositionHistory).mockResolvedValueOnce(snapshots);
    const result = await handleGetPositionHistory(PUBKEY);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      publicKey: PUBKEY,
      days: 30,
      snapshots: [
        {
          timestamp: 1,
          totalValue: 2,
          totalEarned: 0,
          vaults: [
            {
              vaultId: "meridian-usdc",
              protocol: "meridian",
              asset: "USDC",
              value: 2,
              earned: 0,
            },
          ],
        },
      ],
    });
    expect(vi.mocked(getPositionHistory).mock.calls[0]?.[3]).toBe(30);
  });

  it("returns every stored snapshot, unpaginated, when no pagination parameter is sent", async () => {
    const hour = 60 * 60 * 1000;
    const snapshots = Array.from({ length: 1500 }, (_, i) =>
      usdcSnapshot((i + 1) * hour, i)
    );
    vi.mocked(getPositionHistory).mockResolvedValueOnce(snapshots);

    const result = await handleGetPositionHistory(PUBKEY, "90");

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ publicKey: PUBKEY, days: 90 });
    expect((result.body as { snapshots: unknown[] }).snapshots).toHaveLength(
      1500
    );
  });

  it("caps days at the retention window", async () => {
    const result = await handleGetPositionHistory(PUBKEY, "9999");
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ days: 90 });
  });

  it.each(["0", "-1", "1.5", "abc", "", 7])(
    "rejects days=%j with 400",
    async (days) => {
      const result = await handleGetPositionHistory(PUBKEY, days);
      expect(result.status).toBe(400);
      expect(getPositionHistory).not.toHaveBeenCalled();
    }
  );

  it("rejects invalid resolution, limit, and cursor parameters", async () => {
    expect((await handleGetPositionHistory(PUBKEY, "30", "week")).status).toBe(
      400
    );
    expect(
      (await handleGetPositionHistory(PUBKEY, "30", "hour", "0")).status
    ).toBe(400);
    expect(
      (await handleGetPositionHistory(PUBKEY, "30", "hour", "1001")).status
    ).toBe(400);
    expect(
      (await handleGetPositionHistory(PUBKEY, "30", "hour", "10", "bad")).status
    ).toBe(400);
  });

  it.each(["GBP", "", "usdc", 7])(
    "rejects asset=%j with 400 without reading the store",
    async (asset) => {
      const result = await handleGetPositionHistory(
        PUBKEY,
        "30",
        undefined,
        undefined,
        undefined,
        asset
      );
      expect(result.status).toBe(400);
      expect(result.body).toEqual({
        error: "asset must be one of USDC, EURC",
      });
      expect(getPositionHistory).not.toHaveBeenCalled();
    }
  );

  it("returns 503 when the store read fails", async () => {
    const err = new Error("redis down");
    vi.mocked(getPositionHistory).mockRejectedValueOnce(err);
    const result = await handleGetPositionHistory(PUBKEY);
    expect(result.status).toBe(503);
    expect(result.body).toEqual({ error: "Failed to read position history" });
    expect(result.error).toBe(err);
  });

  it("returns only the requested asset's vaults with recomputed totals", async () => {
    vi.mocked(getPositionHistory).mockResolvedValue([
      {
        timestamp: 1,
        vaults: [
          {
            vaultId: "meridian-usdc",
            protocol: "meridian",
            asset: "USDC",
            value: 100,
            earned: 5,
          },
          {
            vaultId: "blend-eurc-fixed",
            protocol: "blend",
            asset: "EURC",
            value: 100,
            earned: 3,
          },
        ],
      },
    ]);

    const usdc = await handleGetPositionHistory(
      PUBKEY,
      "30",
      undefined,
      undefined,
      undefined,
      "USDC"
    );
    expect(usdc.body).toEqual({
      publicKey: PUBKEY,
      days: 30,
      snapshots: [
        {
          timestamp: 1,
          totalValue: 100,
          totalEarned: 5,
          vaults: [
            {
              vaultId: "meridian-usdc",
              protocol: "meridian",
              asset: "USDC",
              value: 100,
              earned: 5,
            },
          ],
        },
      ],
    });

    const eurc = await handleGetPositionHistory(
      PUBKEY,
      "30",
      undefined,
      undefined,
      undefined,
      "EURC"
    );
    expect(
      (
        eurc.body as {
          snapshots: { totalValue: number; totalEarned: number }[];
        }
      ).snapshots[0]
    ).toMatchObject({ totalValue: 100, totalEarned: 3 });
  });

  it("omits snapshots with no vault of the requested asset", async () => {
    vi.mocked(getPositionHistory).mockResolvedValueOnce([
      usdcSnapshot(1, 100),
      {
        timestamp: 2,
        vaults: [
          {
            vaultId: "blend-eurc-fixed",
            protocol: "blend",
            asset: "EURC",
            value: 50,
            earned: 1,
          },
        ],
      },
    ]);

    const result = await handleGetPositionHistory(
      PUBKEY,
      "30",
      undefined,
      undefined,
      undefined,
      "USDC"
    );
    expect((result.body as { snapshots: unknown[] }).snapshots).toHaveLength(1);
  });

  it("returns bounded pages with a stable cursor", async () => {
    const hour = 60 * 60 * 1000;
    vi.mocked(getPositionHistory).mockResolvedValue([
      usdcSnapshot(hour, 1),
      usdcSnapshot(2 * hour, 2, 1),
      usdcSnapshot(3 * hour, 3, 2),
    ]);

    const first = await handleGetPositionHistory(PUBKEY, "30", "hour", "1");
    expect(first.body).toMatchObject({
      truncated: true,
      nextCursor: String(hour),
    });

    const second = await handleGetPositionHistory(
      PUBKEY,
      "30",
      "hour",
      "1",
      String(hour)
    );
    expect(second.body).toMatchObject({
      truncated: true,
      nextCursor: String(2 * hour),
    });
  });
});

describe("filterSnapshotsByAsset", () => {
  it("tags legacy vault entries and keeps only the requested asset", () => {
    const snapshots = [
      {
        timestamp: 1,
        totalValue: 150,
        totalEarned: 8,
        vaults: [
          {
            vaultId: "meridian-usdc",
            protocol: "meridian",
            value: 100,
            earned: 5,
          },
          {
            vaultId: "blend-eurc-fixed",
            protocol: "blend",
            value: 50,
            earned: 3,
          },
        ],
      },
    ] as unknown as PositionSnapshot[];

    expect(filterSnapshotsByAsset(snapshots, "USDC")).toEqual([
      {
        timestamp: 1,
        totalValue: 100,
        totalEarned: 5,
        vaults: [
          {
            vaultId: "meridian-usdc",
            protocol: "meridian",
            asset: "USDC",
            value: 100,
            earned: 5,
          },
        ],
      },
    ]);
  });

  it("drops snapshots with no vault of the requested asset", () => {
    expect(
      filterSnapshotsByAsset(
        [
          {
            timestamp: 1,
            vaults: [
              {
                vaultId: "blend-eurc-fixed",
                protocol: "blend",
                asset: "EURC",
                value: 1,
                earned: 0,
              },
            ],
          },
        ],
        "USDC"
      )
    ).toEqual([]);
  });
});

describe("bucketPositionSnapshots", () => {
  it("keeps the latest value and the min and max in hour buckets", () => {
    const hour = 60 * 60 * 1000;
    const snapshots = [
      { timestamp: hour + 10, totalValue: 10, totalEarned: 1, vaults: [] },
      { timestamp: hour + 20, totalValue: 4, totalEarned: 0.5, vaults: [] },
      { timestamp: hour + 30, totalValue: 12, totalEarned: 2, vaults: [] },
    ];

    const buckets = bucketPositionSnapshots(snapshots, "hour");

    expect(buckets).toHaveLength(1);
    expect(buckets[0]!.totalValue).toBe(12);
    expect(buckets[0]).not.toHaveProperty("first");
    expect(buckets[0]).not.toHaveProperty("last");
    expect(buckets[0]!.min.totalValue).toBe(4);
    expect(buckets[0]!.max.totalValue).toBe(12);
  });

  it("creates stable UTC day buckets", () => {
    const day = 24 * 60 * 60 * 1000;
    const buckets = bucketPositionSnapshots(
      [
        { timestamp: day + 1, totalValue: 1, totalEarned: 0, vaults: [] },
        { timestamp: day + 100, totalValue: 2, totalEarned: 1, vaults: [] },
        { timestamp: 2 * day + 1, totalValue: 3, totalEarned: 2, vaults: [] },
      ],
      "day"
    );

    expect(buckets).toHaveLength(2);
    expect(buckets[0]!.timestamp).toBe(day);
  });
});
