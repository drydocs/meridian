import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@meridian/stellar-sdk-helpers", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>();
  return {
    ...actual,
    fetchTreasurySummary: vi.fn(async () => ({
      treasury: "GTREASURY",
      treasuryShareBalance: "5",
      events: [],
      totals: { feeStroops: "0", treasurySharesStroops: "0" },
    })),
    fetchCoordinatorState: vi.fn(async () => ({
      protocol: "blend",
      adapterId: "ADAPTER_ID",
      totalShares: 1000,
      totalAssets: 1050,
      paused: false,
    })),
    listConfiguredAdapterIds: vi.fn(actual.listConfiguredAdapterIds),
    fetchGovernanceState: vi.fn(async () => ({
      migration: {
        adapter: "CKNOWN",
        snapshotAssets: "100",
        ledgerSeq: 10,
        executableLedger: 17_290,
        currentLedger: 20,
        status: "cooling",
      },
      pendingAdmin: null,
      totalDepositCap: "0",
      depositCap: "0",
    })),
    getKeeperHeartbeat: vi.fn(async () => null),
    loadKeeperHeartbeatStore: vi.fn(() => ({})),
  };
});

// Stub admin-auth so these tests are isolated to the handler contract and do
// not exercise the challenge/verify flow (which has its own test file).
vi.mock("./admin-auth", () => ({
  verifyAdmin: vi.fn(async () => null),
}));

import {
  handleGetCoordinatorVaults,
  handleGetGovernanceState,
  handleGetKeeperHealth,
  handleGetPublicVaultState,
  handleGetTreasurySummary,
  handleGetVaultState,
  resolveCoordinatorVault,
  resolveCoordinatorVaults,
} from "./admin";
import { APP_NETWORK } from "@meridian/shared";
import {
  createInMemoryKeeperHeartbeatStore,
  fetchCoordinatorState,
  fetchGovernanceState,
  fetchTreasurySummary,
  getKeeperHeartbeat,
  KNOWN_POOLS,
  recordKeeperHeartbeat,
  listConfiguredAdapterIds,
} from "@meridian/stellar-sdk-helpers";
import { verifyAdmin } from "./admin-auth";

beforeEach(() => vi.clearAllMocks());

describe("handleGetKeeperHealth", () => {
  it("reports all keepers as unhealthy when no heartbeat has ever been recorded", async () => {
    vi.mocked(getKeeperHeartbeat).mockResolvedValue(null);
    const result = await handleGetKeeperHealth({ env: {} });
    expect(result.status).toBe(200);
    const body = result.body as { keepers: Array<Record<string, unknown>> };
    expect(body.keepers.map((k) => k.id)).toEqual([
      "accrual",
      "migration",
      "snapshot",
      "ttl",
    ]);
    for (const keeper of body.keepers) {
      expect(keeper.lastSuccessMs).toBeNull();
      expect(keeper.healthy).toBe(false);
    }
  });

  it("includes alert only when MERIDIAN_ALERT_WEBHOOK_URL is set and enforces 10-minute overdue threshold with a fixed clock", async () => {
    const store = createInMemoryKeeperHeartbeatStore();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const t0 = 1_700_000_000_000;
    await recordKeeperHeartbeat(
      store,
      "alert",
      APP_NETWORK.network,
      logger,
      t0
    );
    await recordKeeperHeartbeat(
      store,
      "snapshot",
      APP_NETWORK.network,
      logger,
      t0
    );

    vi.mocked(getKeeperHeartbeat).mockImplementation((s, id, net) =>
      s.get(`meridian:keeper:heartbeat:${id}:${net}`)
    );

    const env = {
      MERIDIAN_ALERT_WEBHOOK_URL: "https://hooks.example.com/alert",
    };

    const fresh = await handleGetKeeperHealth({
      env,
      store,
      now: () => t0 + 9 * 60_000,
    });
    const freshKeepers = (
      fresh.body as {
        keepers: Array<{
          id: string;
          lastSuccessMs: number | null;
          healthy: boolean;
        }>;
      }
    ).keepers;
    expect(freshKeepers.map((k) => k.id)).toEqual([
      "accrual",
      "migration",
      "alert",
      "snapshot",
      "ttl",
    ]);
    expect(freshKeepers.find((k) => k.id === "alert")).toMatchObject({
      lastSuccessMs: t0,
      healthy: true,
    });
    expect(freshKeepers.find((k) => k.id === "snapshot")).toMatchObject({
      lastSuccessMs: t0,
      healthy: true,
    });

    const staleAlert = await handleGetKeeperHealth({
      env,
      store,
      now: () => t0 + 10 * 60_000 + 1,
    });
    const staleAlertKeepers = (
      staleAlert.body as {
        keepers: Array<{ id: string; healthy: boolean }>;
      }
    ).keepers;
    expect(staleAlertKeepers.find((k) => k.id === "alert")?.healthy).toBe(
      false
    );
    expect(staleAlertKeepers.find((k) => k.id === "snapshot")?.healthy).toBe(
      true
    );

    const staleSnapshot = await handleGetKeeperHealth({
      env,
      store,
      now: () => t0 + 2 * 60 * 60_000 + 1,
    });
    const staleSnapshotKeepers = (
      staleSnapshot.body as {
        keepers: Array<{ id: string; healthy: boolean }>;
      }
    ).keepers;
    expect(staleSnapshotKeepers.find((k) => k.id === "snapshot")?.healthy).toBe(
      false
    );
  });

  it("reports a keeper healthy when its last success is within schedule", async () => {
    vi.mocked(getKeeperHeartbeat).mockImplementation(async (_store, id) =>
      id === "accrual" ? Date.now() - 60_000 : null
    );
    const result = await handleGetKeeperHealth();
    const body = result.body as { keepers: Array<Record<string, unknown>> };
    const accrual = body.keepers.find((k) => k.id === "accrual");
    expect(accrual?.healthy).toBe(true);
  });

  it("reports a keeper unhealthy when its last success is far overdue", async () => {
    vi.mocked(getKeeperHeartbeat).mockImplementation(async (_store, id) =>
      id === "migration" ? Date.now() - 24 * 60 * 60_000 : null
    );
    const result = await handleGetKeeperHealth();
    const body = result.body as { keepers: Array<Record<string, unknown>> };
    const migration = body.keepers.find((k) => k.id === "migration");
    expect(migration?.healthy).toBe(false);
  });

  it("returns 500 when reading heartbeats throws unexpectedly", async () => {
    const err = new Error("boom");
    vi.mocked(getKeeperHeartbeat).mockRejectedValue(err);
    const result = await handleGetKeeperHealth();
    // getKeeperHeartbeat itself never throws in real usage (see
    // keeper-heartbeat.ts), but the handler still needs to degrade
    // gracefully if a future change to it, or to Promise.all's shape here,
    // ever lets a rejection through.
    expect(result.status).toBe(500);
    expect(result.error).toBe(err);
  });
});

describe("handleGetVaultState", () => {
  it("resolves the coordinator vault from the alternate network map", async () => {
    const originalNetwork = APP_NETWORK.network;
    APP_NETWORK.network = originalNetwork === "testnet" ? "mainnet" : "testnet";
    try {
      const result = await handleGetVaultState("Bearer valid-token");
      expect(result.status).toBe(200);
    } finally {
      APP_NETWORK.network = originalNetwork;
    }
  });

  it("returns the coordinator vault state for an authorized caller", async () => {
    const result = await handleGetVaultState("Bearer valid-token");
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      protocol: "blend",
      adapterId: "ADAPTER_ID",
      totalShares: 1000,
      totalAssets: 1050,
      paused: false,
    });
    expect(verifyAdmin).toHaveBeenCalledWith(
      expect.any(String),
      "Bearer valid-token"
    );
  });

  it("returns the auth error when verifyAdmin rejects the caller", async () => {
    vi.mocked(verifyAdmin).mockResolvedValueOnce({
      status: 401,
      body: { error: "Admin authentication required" },
    });
    const result = await handleGetVaultState(undefined);
    expect(result.status).toBe(401);
    expect(fetchCoordinatorState).not.toHaveBeenCalled();
  });

  it("returns 403 when the caller is no longer the current admin", async () => {
    vi.mocked(verifyAdmin).mockResolvedValueOnce({
      status: 403,
      body: { error: "Admin access required" },
    });
    const result = await handleGetVaultState("Bearer stale-token");
    expect(result.status).toBe(403);
    expect(fetchCoordinatorState).not.toHaveBeenCalled();
  });

  it("returns 503 when the on-chain read fails", async () => {
    const err = new Error("rpc unavailable");
    vi.mocked(fetchCoordinatorState).mockRejectedValueOnce(err);
    const result = await handleGetVaultState("Bearer valid-token");
    expect(result.status).toBe(503);
    expect(result.error).toBe(err);
  });

  it("returns 404 when no Meridian coordinator vault is configured for this network", async () => {
    // No mocking hook exists for "no configured vault" today, so simulate it
    // directly: temporarily remove all Meridian entries from the mainnet pool
    // map so the handler's find() returns undefined and triggers the 404 path.
    // Removing the key (not just mutating a property) bypasses the Vitest ESM
    // module isolation issue where property mutations on spread objects are not
    // visible across module boundaries.
    //
    // Targets mainnet: APP_NETWORK defaults to mainnet (the live deployment)
    // unless STELLAR_NETWORK=testnet is set at import time, which it isn't.
    const pools = KNOWN_POOLS.mainnet;
    const removed: Record<string, (typeof pools)[string]> = {};
    for (const [key, val] of Object.entries(pools)) {
      if (val.protocol === "meridian") {
        removed[key] = val;
        delete pools[key];
      }
    }
    if (Object.keys(removed).length === 0) {
      throw new Error("expected at least one mainnet meridian pool to exist");
    }

    try {
      const result = await handleGetVaultState("Bearer valid-token");
      expect(result.status).toBe(404);
      expect(result.body).toEqual({
        error: "No Meridian coordinator vault configured for this network",
      });
      // verifyAdmin is never reached when vault lookup fails.
      expect(verifyAdmin).not.toHaveBeenCalled();
    } finally {
      for (const [key, val] of Object.entries(removed)) {
        pools[key] = val;
      }
    }
  });
});

describe("handleGetPublicVaultState", () => {
  it("returns the coordinator vault state without checking a session", async () => {
    const result = await handleGetPublicVaultState();

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      protocol: "blend",
      adapterId: "ADAPTER_ID",
      totalShares: 1000,
      totalAssets: 1050,
      paused: false,
    });
    expect(verifyAdmin).not.toHaveBeenCalled();
  });

  it("returns 503 when the on-chain read fails", async () => {
    const err = new Error("rpc unavailable");
    vi.mocked(fetchCoordinatorState).mockRejectedValueOnce(err);

    const result = await handleGetPublicVaultState();

    expect(result.status).toBe(503);
    expect(result.error).toBe(err);
  });

  it("returns 404 when no Meridian coordinator vault is configured for this network", async () => {
    const pools = KNOWN_POOLS.mainnet;
    const removed: Record<string, (typeof pools)[string]> = {};
    for (const [key, val] of Object.entries(pools)) {
      if (val.protocol === "meridian") {
        removed[key] = val;
        delete pools[key];
      }
    }

    try {
      const result = await handleGetPublicVaultState();
      expect(result.status).toBe(404);
      expect(fetchCoordinatorState).not.toHaveBeenCalled();
    } finally {
      for (const [key, val] of Object.entries(removed)) {
        pools[key] = val;
      }
    }
  });
});

describe("handleGetGovernanceState", () => {
  afterEach(() => {
    delete process.env.MERIDIAN_ADAPTER_BLEND_ID;
  });

  it("returns the governance state and recognises a configured target", async () => {
    process.env.MERIDIAN_ADAPTER_BLEND_ID = "CKNOWN";
    const result = await handleGetGovernanceState("Bearer valid-token");
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      migration: { adapter: "CKNOWN", adapterRecognised: true },
    });
  });

  it("flags a target that is not a configured adapter", async () => {
    process.env.MERIDIAN_ADAPTER_BLEND_ID = "COTHER";
    const result = await handleGetGovernanceState("Bearer valid-token");
    expect(result.body).toMatchObject({
      migration: { adapterRecognised: false },
    });
  });

  it("flags every target when the adapter config is ambiguous", async () => {
    // Two env names for one protocol make the keeper's loader throw.
    vi.mocked(listConfiguredAdapterIds).mockImplementationOnce(() => {
      throw new Error("both resolve to the same migration candidate");
    });
    const result = await handleGetGovernanceState("Bearer valid-token");
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      migration: { adapterRecognised: false },
    });
  });

  it("passes a null migration through", async () => {
    vi.mocked(fetchGovernanceState).mockResolvedValueOnce({
      migration: null,
      pendingAdmin: "GNOMINEE",
      totalDepositCap: "5",
      depositCap: "5",
    });
    const result = await handleGetGovernanceState("Bearer valid-token");
    expect(result.body).toMatchObject({
      migration: null,
      pendingAdmin: "GNOMINEE",
    });
  });

  it.each([
    [401, "Admin authentication required"],
    [403, "Admin access required"],
  ])(
    "returns the %i auth error without reading the chain",
    async (status, error) => {
      vi.mocked(verifyAdmin).mockResolvedValueOnce({ status, body: { error } });
      const result = await handleGetGovernanceState("Bearer bad");
      expect(result.status).toBe(status);
      expect(fetchGovernanceState).not.toHaveBeenCalled();
    }
  );

  it("returns 503 when the on-chain read fails", async () => {
    vi.mocked(fetchGovernanceState).mockRejectedValueOnce(new Error("rpc"));
    const result = await handleGetGovernanceState("Bearer valid-token");
    expect(result.status).toBe(503);
  });
});

describe("handleGetTreasurySummary", () => {
  it("returns the summary for an authorized caller", async () => {
    const result = await handleGetTreasurySummary("Bearer valid-token", {
      startLedger: "123",
    });
    expect(result.status).toBe(200);
    expect(fetchTreasurySummary).toHaveBeenCalledWith(
      expect.objectContaining({ startLedger: 123 })
    );
    expect(verifyAdmin).toHaveBeenCalledWith(
      expect.any(String),
      "Bearer valid-token"
    );
  });

  it("passes a cursor through", async () => {
    await handleGetTreasurySummary("Bearer valid-token", { cursor: "abc" });
    expect(fetchTreasurySummary).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: "abc" })
    );
  });

  it("returns the auth error without reading the chain", async () => {
    vi.mocked(verifyAdmin).mockResolvedValueOnce({
      status: 403,
      body: { error: "Admin access required" },
    });
    const result = await handleGetTreasurySummary("Bearer stale-token");
    expect(result.status).toBe(403);
    expect(fetchTreasurySummary).not.toHaveBeenCalled();
  });

  it.each([
    [{ startLedger: "abc" }],
    [{ startLedger: "0" }],
    [{ startLedger: ["1", "2"] }],
    [{ cursor: ["a", "b"] }],
    [{ cursor: "" }],
    [{ cursor: "a", startLedger: "5" }],
  ])("rejects the invalid query %j with 400", async (query) => {
    const result = await handleGetTreasurySummary("Bearer valid-token", query);
    expect(result.status).toBe(400);
    expect(fetchTreasurySummary).not.toHaveBeenCalled();
  });

  it("returns 503 when the on-chain read fails", async () => {
    vi.mocked(fetchTreasurySummary).mockRejectedValueOnce(new Error("rpc"));
    const result = await handleGetTreasurySummary("Bearer valid-token");
    expect(result.status).toBe(503);
  });
});

describe("multi-vault coordinator selection", () => {
  const SECOND_CONTRACT_ID =
    "CEURCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

  function withSecondMainnetVault<T>(fn: () => Promise<T> | T): Promise<T> {
    const base = KNOWN_POOLS.mainnet["meridian-usdc"]!;
    KNOWN_POOLS.mainnet["meridian-eurc"] = {
      ...base,
      id: "meridian-eurc",
      asset: "EURC",
      contractId: SECOND_CONTRACT_ID,
    };
    return Promise.resolve()
      .then(fn)
      .finally(() => {
        delete KNOWN_POOLS.mainnet["meridian-eurc"];
      });
  }

  it("lists all configured Meridian vaults and resolves individual vaults by id", async () => {
    await withSecondMainnetVault(() => {
      const vaults = resolveCoordinatorVaults();
      expect(vaults).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "meridian-usdc", asset: "USDC" }),
          {
            id: "meridian-eurc",
            asset: "EURC",
            contractId: SECOND_CONTRACT_ID,
          },
        ])
      );
      expect(resolveCoordinatorVault("meridian-eurc")).toEqual({
        id: "meridian-eurc",
        asset: "EURC",
        contractId: SECOND_CONTRACT_ID,
      });
      expect(resolveCoordinatorVault("unknown")).toBeNull();

      const listRes = handleGetCoordinatorVaults();
      expect(listRes.status).toBe(200);
      expect(listRes.body).toEqual({
        vaults: expect.arrayContaining([
          expect.objectContaining({ id: "meridian-usdc", asset: "USDC" }),
          {
            id: "meridian-eurc",
            asset: "EURC",
            contractId: SECOND_CONTRACT_ID,
          },
        ]),
      });
    });
  });

  it("requires vault id when multiple vaults exist and rejects unknown ids with 404", async () => {
    await withSecondMainnetVault(async () => {
      expect((await handleGetVaultState("Bearer valid-token")).status).toBe(
        400
      );
      expect(
        (await handleGetVaultState("Bearer valid-token", "unknown")).status
      ).toBe(404);
      expect((await handleGetPublicVaultState()).status).toBe(400);
      expect((await handleGetPublicVaultState("unknown")).status).toBe(404);
      expect(
        (await handleGetGovernanceState("Bearer valid-token")).status
      ).toBe(400);
      expect(
        (await handleGetTreasurySummary("Bearer valid-token")).status
      ).toBe(400);

      const state = await handleGetVaultState(
        "Bearer valid-token",
        "meridian-eurc"
      );
      expect(state.status).toBe(200);
      expect(verifyAdmin).toHaveBeenCalledWith(
        SECOND_CONTRACT_ID,
        "Bearer valid-token"
      );
      expect(fetchCoordinatorState).toHaveBeenCalledWith(
        expect.objectContaining({ contractId: SECOND_CONTRACT_ID })
      );
    });
  });
});
