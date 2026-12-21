import { describe, it, expect, vi, beforeEach } from "vitest";

const FIXTURE_EVENTS = [
  {
    id: "evt-001",
    ledgerSequence: 105,
    transactionHash: "0000000000000000000000000000000000000000000000000000000000000105",
    timestamp: new Date("2026-11-18T12:00:00.000Z"),
    type: "deposit",
    caller: "GCALLER",
    amount: "1000",
    adapterSharesCredited: "990",
    sharesMinted: "990",
  },
  {
    id: "evt-002",
    ledgerSequence: 104,
    transactionHash: "0000000000000000000000000000000000000000000000000000000000000104",
    timestamp: new Date("2026-11-18T11:00:00.000Z"),
    type: "withdraw",
    caller: "GCALLER",
    shares: "500",
    usdcOut: "505",
  },
  {
    id: "evt-003",
    ledgerSequence: 103,
    transactionHash: "0000000000000000000000000000000000000000000000000000000000000103",
    timestamp: new Date("2026-11-18T10:00:00.000Z"),
    type: "performance_fee",
    caller: "GCALLER",
    treasury: "GTREASURY",
    fee: "100",
    treasuryShares: "99",
  },
  {
    id: "evt-004",
    ledgerSequence: 102,
    transactionHash: "0000000000000000000000000000000000000000000000000000000000000102",
    timestamp: new Date("2026-11-18T09:00:00.000Z"),
    type: "paused",
    paused: true,
  },
];

vi.mock("@meridian/stellar-sdk-helpers", () => ({
  fetchVaultsWithCache: vi.fn(async () => ({
    vaults: [{ id: "blend-usdc-fixed", protocol: "blend" }],
    cached: false,
  })),
  fetchAllVaults: vi.fn(async () => [
    { id: "blend-usdc-fixed", protocol: "blend" },
    {
      id: "meridian-usdc",
      protocol: "meridian",
      contractId: "CBOE7JPROCMUKQ4NJWPKCLBBQGHLTGV4X3463DHK4D7KX6KWXGZETAJL",
      assetId: "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU",
      asset: "USDC",
    },
  ]),
  selectBestVault: vi.fn(() => ({ id: "blend-usdc-fixed" })),
  isVaultCacheWarm: vi.fn(() => false),
  loadVaultEventsStore: vi.fn(() => ({
    async getEventsNewerThan(_network: string, _vaultContractId: string, fromLedger: number, limit: number) {
      return FIXTURE_EVENTS
        .filter((e) => e.ledgerSequence > fromLedger)
        .sort((a, b) => b.ledgerSequence - a.ledgerSequence)
        .slice(0, limit);
    },
    async getEventsOlderThan(_network: string, _vaultContractId: string, toLedger: number, limit: number) {
      return FIXTURE_EVENTS
        .filter((e) => e.ledgerSequence < toLedger)
        .sort((a, b) => b.ledgerSequence - a.ledgerSequence)
        .slice(0, limit);
    },
    async getHighestLedger() {
      return 105;
    },
  })),
  KNOWN_POOLS: {
    testnet: {
      "meridian-usdc": {
        id: "meridian-usdc",
        name: "Meridian",
        protocol: "meridian",
        label: "USDC Vault",
        contractId:
          "CBOE7JPROCMUKQ4NJWPKCLBBQGHLTGV4X3463DHK4D7KX6KWXGZETAJL",
        assetId: "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU",
        asset: "USDC",
      },
    },
    mainnet: {
      "meridian-usdc": {
        id: "meridian-usdc",
        name: "Meridian",
        protocol: "meridian",
        label: "USDC Vault",
        contractId:
          "CBRAD5MD7CCXNXRLRGTRKG4NNZKR3N643VUEBNJGWB2L6KLZDLFWMXHQ",
        assetId: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
        asset: "USDC",
      },
    },
  },
}));

import { handleGetVaults, handleGetVaultById, handleGetVaultEvents } from "./vaults";
import {
  fetchVaultsWithCache,
  fetchAllVaults,
  selectBestVault,
} from "@meridian/stellar-sdk-helpers";

beforeEach(() => vi.clearAllMocks());

describe("handleGetVaults", () => {
  it("returns the vault list with recommendedVaultId and cached flag", async () => {
    const result = await handleGetVaults();
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      vaults: [{ id: "blend-usdc-fixed" }],
      recommendedVaultId: "blend-usdc-fixed",
      cached: false,
    });
  });

  it("returns cached: true when fetchVaultsWithCache reports a cache hit", async () => {
    vi.mocked(fetchVaultsWithCache).mockResolvedValueOnce({
      vaults: [
        {
          id: "blend-usdc-fixed",
          protocol: "blend",
          asset: "USDC",
          name: "Blend USDC",
          label: "Blend",
          apy: 5,
          tvl: 1000,
          userBalance: 0,
          riskLevel: "safe",
        },
      ],
      cached: true,
    });
    const result = await handleGetVaults();
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      cached: true,
    });
  });

  it("returns stale and cacheAgeSeconds when fetchVaultsWithCache reports stale data", async () => {
    vi.mocked(fetchVaultsWithCache).mockResolvedValueOnce({
      vaults: [
        {
          id: "blend-usdc-fixed",
          protocol: "blend",
          asset: "USDC",
          name: "Blend USDC",
          label: "Blend",
          apy: 5,
          tvl: 1000,
          userBalance: 0,
          riskLevel: "safe",
        },
      ],
      cached: false,
      stale: true,
      cacheAgeSeconds: 180,
    });
    const result = await handleGetVaults();
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      stale: true,
      cacheAgeSeconds: 180,
    });
  });

  it("omits stale fields when upstream succeeds", async () => {
    const result = await handleGetVaults();
    expect(result.status).toBe(200);
    expect((result.body as Record<string, unknown>).stale).toBeUndefined();
    expect(
      (result.body as Record<string, unknown>).cacheAgeSeconds
    ).toBeUndefined();
  });

  it("returns 500 when the vault fetch fails", async () => {
    const err = new Error("fetch failed");
    vi.mocked(fetchVaultsWithCache).mockRejectedValueOnce(err);
    const result = await handleGetVaults();
    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: "Failed to fetch vaults" });
    expect(result.error).toBe(err);
  });

  it("sets recommendedVaultId to null when no best vault is found", async () => {
    vi.mocked(selectBestVault).mockReturnValueOnce(null);
    const result = await handleGetVaults();
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ recommendedVaultId: null });
  });
});

describe("handleGetVaultById", () => {
  it("returns the matching vault", async () => {
    const result = await handleGetVaultById("blend-usdc-fixed");
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ id: "blend-usdc-fixed" });
  });

  it("returns 404 when the vault is not found in the fetched list", async () => {
    vi.mocked(fetchAllVaults).mockResolvedValueOnce([]);
    const result = await handleGetVaultById("unknown");
    expect(result.status).toBe(404);
    expect(result.body).toEqual({
      error: "vault not found",
      vaultId: "unknown",
    });
  });

  it("returns 500 when the vault fetch fails", async () => {
    const err = new Error("fetch failed");
    vi.mocked(fetchAllVaults).mockRejectedValueOnce(err);
    const result = await handleGetVaultById("blend-usdc-fixed");
    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: "Failed to fetch vault" });
    expect(result.error).toBe(err);
  });
});

describe("handleGetVaultEvents", () => {
  it("returns events newest first", async () => {
    const result = await handleGetVaultEvents({
      vaultId: "meridian-usdc",
    });
    expect(result.status).toBe(200);
    expect(result.body).toHaveProperty("events");
    const events = result.body.events as Array<{ ledgerSequence: number }>;
    expect(events.length).toBeGreaterThan(0);
    for (let i = 1; i < events.length; i++) {
      expect(events[i - 1].ledgerSequence).toBeGreaterThanOrEqual(events[i].ledgerSequence);
    }
  });

  it("fromLedger filters events to those with ledger > fromLedger", async () => {
    const result = await handleGetVaultEvents({
      vaultId: "meridian-usdc",
      fromLedger: 103,
    });
    expect(result.status).toBe(200);
    const events = result.body.events as Array<{ ledgerSequence: number }>;
    for (const event of events) {
      expect(event.ledgerSequence).toBeGreaterThan(103);
    }
  });

  it("limit parameter limits the number of events", async () => {
    const result = await handleGetVaultEvents({
      vaultId: "meridian-usdc",
      limit: 2,
    });
    expect(result.status).toBe(200);
    const events = result.body.events as Array<{ ledgerSequence: number }>;
    expect(events.length).toBeLessThanOrEqual(2);
  });

  it("account filter returns only events for that caller", async () => {
    const result = await handleGetVaultEvents({
      vaultId: "meridian-usdc",
      account: "GCALLER",
    });
    expect(result.status).toBe(200);
    const events = result.body.events as Array<{ caller?: string; type: string }>;
    for (const event of events) {
      if (event.type === "deposit" || event.type === "withdraw") {
        expect(event.caller).toBe("GCALLER");
      }
    }
  });

  it("type filter returns only events of that type", async () => {
    const result = await handleGetVaultEvents({
      vaultId: "meridian-usdc",
      type: "deposit",
    });
    expect(result.status).toBe(200);
    const events = result.body.events as Array<{ type: string }>;
    for (const event of events) {
      expect(event.type).toBe("deposit");
    }
  });

  it("returns 400 when vaultId is not found", async () => {
    const result = await handleGetVaultEvents({
      vaultId: "unknown-vault",
    });
    expect(result.status).toBe(404);
    expect(result.body).toEqual({ error: "vault not found", vaultId: "unknown-vault" });
  });

  it("returns 400 when fromLedger is negative", async () => {
    const result = await handleGetVaultEvents({
      vaultId: "meridian-usdc",
      fromLedger: -1,
    });
    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      error: "fromLedger must be a non-negative integer",
      vaultId: "meridian-usdc",
    });
  });

  it("returns 400 when fromLedger is not a safe integer", async () => {
    const result = await handleGetVaultEvents({
      vaultId: "meridian-usdc",
      fromLedger: Number.MAX_SAFE_INTEGER + 1,
    });
    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      error: "fromLedger must be a non-negative integer",
      vaultId: "meridian-usdc",
    });
  });

  it("returns 400 when limit exceeds maximum", async () => {
    const result = await handleGetVaultEvents({
      vaultId: "meridian-usdc",
      limit: 2000,
    });
    expect(result.status).toBe(400);
    expect(result.body.error).toContain("limit must be an integer between 1 and 1000");
  });

  it("returns 400 when limit is not a positive integer", async () => {
    const result = await handleGetVaultEvents({
      vaultId: "meridian-usdc",
      limit: 0,
    });
    expect(result.status).toBe(400);
    expect(result.body.error).toContain("limit must be an integer between 1 and 1000");
  });

  it("cursor pagination works", async () => {
    const firstPage = await handleGetVaultEvents({
      vaultId: "meridian-usdc",
      limit: 2,
    });
    expect(firstPage.status).toBe(200);
    const firstBody = firstPage.body as { nextCursor?: string | null };
    if (firstBody.nextCursor) {
      const secondPage = await handleGetVaultEvents({
        vaultId: "meridian-usdc",
        cursor: firstBody.nextCursor,
      });
      expect(secondPage.status).toBe(200);
    }
  });

  it("cursor pagination continues from the last event's ledger", async () => {
    // First get a cursor from a query
    const firstPage = await handleGetVaultEvents({
      vaultId: "meridian-usdc",
      limit: 2,
    });
    expect(firstPage.status).toBe(200);
    const firstBody = firstPage.body as { nextCursor?: string | null };
    if (firstBody.nextCursor) {
      // Use the cursor - it should continue from where we left off
      const secondPage = await handleGetVaultEvents({
        vaultId: "meridian-usdc",
        cursor: firstBody.nextCursor,
      });
      expect(secondPage.status).toBe(200);
      const secondEvents = secondPage.body.events as Array<{ ledgerSequence: number }>;
      // The cursor encodes the last event's ledger, so we should get events older than that
      if (secondEvents.length > 0) {
        const lastFirstPage = (firstPage.body.events as Array<{ ledgerSequence: number }>)[1];
        expect(secondEvents[0].ledgerSequence).toBeLessThan(lastFirstPage.ledgerSequence);
      }
    }
  });

  it("cursor takes precedence over fromLedger", async () => {
    // First get a cursor from a query
    const firstPage = await handleGetVaultEvents({
      vaultId: "meridian-usdc",
      limit: 2,
    });
    expect(firstPage.status).toBe(200);
    const firstBody = firstPage.body as { nextCursor?: string | null };
    if (firstBody.nextCursor) {
      // Use the cursor with a different fromLedger - cursor should take precedence
      const secondPage = await handleGetVaultEvents({
        vaultId: "meridian-usdc",
        cursor: firstBody.nextCursor,
        fromLedger: 100, // This should be ignored in favor of cursor
      });
      expect(secondPage.status).toBe(200);
      const secondEvents = secondPage.body.events as Array<{ ledgerSequence: number }>;
      // Should get the same results as without fromLedger
      if (secondEvents.length > 0) {
        const lastFirstPage = (firstPage.body.events as Array<{ ledgerSequence: number }>)[1];
        expect(secondEvents[0].ledgerSequence).toBeLessThan(lastFirstPage.ledgerSequence);
      }
    }
  });
});
