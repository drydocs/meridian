import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import Fastify from "fastify";
import { adminRoute } from "../routes/admin.js";
import { keepersRoute } from "../routes/keepers.js";

vi.mock("@meridian/api-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@meridian/api-core")>();
  return {
    ...actual,
    handleGetProtectedAdminHistory: vi.fn(),
    handleGetVaultState: vi.fn(),
    handleGetGovernanceState: vi.fn(),
    handleGetTreasurySummary: vi.fn(),
    handleGetKeeperHealth: vi.fn(),
    handleGetKeeperPlan: vi.fn(),
    handleGetKeeperDoctor: vi.fn(),
    createAdminChallenge: vi.fn(),
    verifyAdminChallenge: vi.fn(),
  };
});

import {
  createAdminChallenge,
  handleGetProtectedAdminHistory,
  handleGetVaultState,
  handleGetGovernanceState,
  handleGetTreasurySummary,
  handleGetKeeperHealth,
  handleGetKeeperPlan,
  handleGetKeeperDoctor,
  verifyAdminChallenge,
} from "@meridian/api-core";

function buildApp() {
  const app = Fastify({ logger: false });
  app.register(adminRoute, { prefix: "/api/v1/admin" });
  app.register(keepersRoute, { prefix: "/api/v1/keepers" });
  return app;
}

beforeAll(async () => {
  await buildApp().ready();
}, 60_000);

beforeEach(() => vi.clearAllMocks());

describe("GET /api/v1/admin/vault-state", () => {
  it("returns 200 with the coordinator vault state", async () => {
    const app = buildApp();
    const state = {
      protocol: "blend",
      adapterId: "ADAPTER_ID",
      totalShares: 1000,
      totalAssets: 1050,
      paused: false,
    };
    vi.mocked(handleGetVaultState).mockResolvedValue({
      status: 200,
      body: state,
    });

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/admin/vault-state",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(state);
    expect(handleGetVaultState).toHaveBeenCalledTimes(1);
  });

  it("returns 404 when no coordinator vault is configured", async () => {
    const app = buildApp();
    vi.mocked(handleGetVaultState).mockResolvedValue({
      status: 404,
      body: { error: "No Meridian coordinator vault configured" },
    });

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/admin/vault-state",
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toHaveProperty("error");
  });

  it("returns 503 and logs when the on-chain read fails", async () => {
    const app = buildApp();
    const logError = vi.spyOn(app.log, "error");
    const err = new Error("rpc unavailable");
    vi.mocked(handleGetVaultState).mockResolvedValue({
      status: 503,
      body: { error: "Failed to read vault state" },
      error: err,
    });

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/admin/vault-state",
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "Failed to read vault state" });
    expect(logError).toHaveBeenCalledWith(
      err,
      "[admin] failed to read vault state"
    );
  });

  it("does not log an error on success", async () => {
    const app = buildApp();
    const logError = vi.spyOn(app.log, "error");
    vi.mocked(handleGetVaultState).mockResolvedValue({
      status: 200,
      body: {},
    });

    await app.inject({ method: "GET", url: "/api/v1/admin/vault-state" });
    expect(logError).not.toHaveBeenCalled();
  });

  it("returns 404 for unregistered admin paths", async () => {
    const app = buildApp();
    const unknown = await app.inject({
      method: "GET",
      url: "/api/v1/admin/nope",
    });
    expect(unknown.statusCode).toBe(404);
  });

  it("rejects non-GET admin methods with 405", async () => {
    const app = buildApp();
    for (const url of [
      "/api/v1/admin/vault-state",
      "/api/v1/admin/history?vaultId=meridian-usdc",
    ]) {
      const post = await app.inject({ method: "POST", url });
      expect(post.statusCode).toBe(405);
      expect(post.headers.allow).toBe("GET");
      for (const method of ["PUT", "PATCH", "DELETE"] as const) {
        const res = await app.inject({ method, url });
        expect(res.statusCode).toBe(405);
        expect(res.headers.allow).toBe("GET");
      }
    }
    expect(handleGetVaultState).not.toHaveBeenCalled();
    expect(handleGetProtectedAdminHistory).not.toHaveBeenCalled();
  });

  it("rejects non-POST methods on the sign-in routes with 405", async () => {
    const app = buildApp();
    for (const url of ["/api/v1/admin/challenge", "/api/v1/admin/verify"]) {
      for (const method of ["GET", "PUT", "PATCH", "DELETE"] as const) {
        const res = await app.inject({ method, url });
        expect(res.statusCode).toBe(405);
        expect(res.headers.allow).toBe("POST");
      }
    }
    expect(createAdminChallenge).not.toHaveBeenCalled();
    expect(verifyAdminChallenge).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/admin/challenge", () => {
  it("requires a wallet address", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/admin/challenge",
      payload: {},
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "address is required" });
    expect(createAdminChallenge).not.toHaveBeenCalled();
  });

  it("returns the challenge result and logs failures", async () => {
    const app = buildApp();
    const logError = vi.spyOn(app.log, "error");
    const err = new Error("challenge store unavailable");
    vi.mocked(createAdminChallenge).mockResolvedValue({
      status: 503,
      body: { error: "Admin authentication unavailable" },
      error: err,
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/admin/challenge",
      payload: { address: "GADMIN" },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "Admin authentication unavailable" });
    expect(createAdminChallenge).toHaveBeenCalledWith("GADMIN");
    expect(logError).toHaveBeenCalledWith(
      err,
      "[admin] challenge creation failed"
    );
  });

  it("returns a successful challenge without logging", async () => {
    const app = buildApp();
    const logError = vi.spyOn(app.log, "error");
    vi.mocked(createAdminChallenge).mockResolvedValue({
      status: 200,
      body: { challenge: "challenge", expiresAt: 123 },
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/admin/challenge",
      payload: { address: "GADMIN" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ challenge: "challenge", expiresAt: 123 });
    expect(logError).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/admin/verify", () => {
  it("requires all signed-proof fields", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/admin/verify",
      payload: { address: "GADMIN" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: "address, challenge and signature are required",
    });
    expect(verifyAdminChallenge).not.toHaveBeenCalled();
  });

  it("rejects a non-string wallet address even when the other proof fields exist", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/admin/verify",
      payload: {
        address: 123,
        challenge: "challenge",
        signature: "signature",
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: "address, challenge and signature are required",
    });
    expect(verifyAdminChallenge).not.toHaveBeenCalled();
  });

  it("returns the verification result and logs failures", async () => {
    const app = buildApp();
    const logError = vi.spyOn(app.log, "error");
    const err = new Error("invalid signature");
    vi.mocked(verifyAdminChallenge).mockResolvedValue({
      status: 401,
      body: { error: "Invalid admin proof" },
      error: err,
    });

    const proof = {
      address: "GADMIN",
      challenge: "challenge",
      signature: "signature",
    };
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/admin/verify",
      payload: proof,
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "Invalid admin proof" });
    expect(verifyAdminChallenge).toHaveBeenCalledWith(proof);
    expect(logError).toHaveBeenCalledWith(err, "[admin] verify failed");
  });

  it("returns a successful verification without logging", async () => {
    const app = buildApp();
    const logError = vi.spyOn(app.log, "error");
    vi.mocked(verifyAdminChallenge).mockResolvedValue({
      status: 200,
      body: { token: "session-token", expiresAt: 123 },
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/admin/verify",
      payload: {
        address: "GADMIN",
        challenge: "challenge",
        signature: "signature",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ token: "session-token", expiresAt: 123 });
    expect(logError).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/admin/history", () => {
  it("returns admin actions for the requested vault", async () => {
    const app = buildApp();
    const actions = [{ action: "pause", ledger: 42 }];
    vi.mocked(handleGetProtectedAdminHistory).mockResolvedValue({
      status: 200,
      body: { vaultId: "meridian-usdc", actions },
    });

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/admin/history?vaultId=meridian-usdc",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ vaultId: "meridian-usdc", actions });
    // The handler gets the vaultId, the Authorization header (undefined when
    // the request has none) and the cursor (undefined when absent).
    expect(handleGetProtectedAdminHistory).toHaveBeenCalledWith(
      "meridian-usdc",
      undefined,
      undefined
    );
  });

  it("forwards the Authorization header and the cursor to the handler", async () => {
    const app = buildApp();
    vi.mocked(handleGetProtectedAdminHistory).mockResolvedValue({
      status: 200,
      body: { vaultId: "meridian-usdc", actions: [], nextCursor: null },
    });

    await app.inject({
      method: "GET",
      url: "/api/v1/admin/history?vaultId=meridian-usdc&cursor=abc",
      headers: { authorization: "Bearer token" },
    });
    expect(handleGetProtectedAdminHistory).toHaveBeenCalledWith(
      "meridian-usdc",
      "Bearer token",
      "abc"
    );
  });

  it("answers 401 when the handler rejects the session", async () => {
    const app = buildApp();
    vi.mocked(handleGetProtectedAdminHistory).mockResolvedValue({
      status: 401,
      body: { error: "Admin authentication required" },
    });

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/admin/history?vaultId=meridian-usdc",
    });
    expect(res.statusCode).toBe(401);
  });

  it("rejects a repeated cursor parameter without calling the handler", async () => {
    const app = buildApp();
    vi.mocked(handleGetProtectedAdminHistory).mockClear();

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/admin/history?vaultId=meridian-usdc&cursor=a&cursor=b",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: "Invalid cursor",
      vaultId: "meridian-usdc",
    });
    expect(handleGetProtectedAdminHistory).not.toHaveBeenCalled();
  });

  it("forwards undefined when vault is omitted so the handler applies single-vault fallback or 400", async () => {
    const app = buildApp();
    vi.mocked(handleGetProtectedAdminHistory).mockResolvedValue({
      status: 400,
      body: { error: "vault is required" },
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/admin/history",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "vault is required" });
    expect(handleGetProtectedAdminHistory).toHaveBeenCalledWith(
      undefined,
      undefined,
      undefined
    );
  });

  it("returns the handler status and logs an error", async () => {
    const app = buildApp();
    const logError = vi.spyOn(app.log, "error");
    const err = new Error("horizon unavailable");
    vi.mocked(handleGetProtectedAdminHistory).mockResolvedValue({
      status: 500,
      body: { error: "Failed to fetch admin history" },
      error: err,
    });

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/admin/history?vaultId=meridian-usdc",
    });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "Failed to fetch admin history" });
    expect(logError).toHaveBeenCalledWith(
      err,
      "[admin] failed to read admin history"
    );
  });
});

describe("GET /api/v1/keepers/health", () => {
  it("returns 200 with the keeper health report", async () => {
    const app = buildApp();
    const body = {
      keepers: [
        { id: "accrual", intervalMs: 1, lastSuccessMs: 5, healthy: true },
        { id: "migration", intervalMs: 2, lastSuccessMs: null, healthy: false },
      ],
      checkedAt: "2026-01-01T00:00:00.000Z",
    };
    vi.mocked(handleGetKeeperHealth).mockResolvedValue({ status: 200, body });

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/keepers/health",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(body);
    expect(handleGetKeeperHealth).toHaveBeenCalledTimes(1);
  });

  it("returns 500 and logs when reading keeper health fails", async () => {
    const app = buildApp();
    const logError = vi.spyOn(app.log, "error");
    const err = new Error("store unreachable");
    vi.mocked(handleGetKeeperHealth).mockResolvedValue({
      status: 500,
      body: { error: "Failed to read keeper health" },
      error: err,
    });

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/keepers/health",
    });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "Failed to read keeper health" });
    expect(logError).toHaveBeenCalledWith(
      err,
      "[keepers] failed to read keeper health"
    );
  });

  it("does not log an error on success", async () => {
    const app = buildApp();
    const logError = vi.spyOn(app.log, "error");
    vi.mocked(handleGetKeeperHealth).mockResolvedValue({
      status: 200,
      body: { keepers: [] },
    });

    await app.inject({ method: "GET", url: "/api/v1/keepers/health" });
    expect(logError).not.toHaveBeenCalled();
  });

  it("does not expose accrue/rebalance and rejects non-GET methods", async () => {
    const app = buildApp();
    for (const url of ["/api/v1/keepers/accrue", "/api/v1/keepers/rebalance"]) {
      const res = await app.inject({ method: "POST", url });
      expect(res.statusCode).toBe(404);
    }
    const post = await app.inject({
      method: "POST",
      url: "/api/v1/keepers/health",
    });
    expect(post.statusCode).toBe(404);
    expect(handleGetKeeperHealth).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/keepers/plan", () => {
  it("returns 200 with the migration keeper plan", async () => {
    const app = buildApp();
    const body = {
      network: "testnet",
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:01.000Z",
      configured: true,
      candidateAdapters: [],
      discoveredVaults: [],
      vaults: [],
      skipped: [],
      failures: [],
    };
    vi.mocked(handleGetKeeperPlan).mockResolvedValue({ status: 200, body });

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/keepers/plan",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(body);
    expect(handleGetKeeperPlan).toHaveBeenCalledTimes(1);
  });

  it("returns 500 and logs when building keeper plan fails", async () => {
    const app = buildApp();
    const logError = vi.spyOn(app.log, "error");
    const err = new Error("store unreachable");
    vi.mocked(handleGetKeeperPlan).mockResolvedValue({
      status: 500,
      body: { error: "Failed to build keeper plan" },
      error: err,
    });

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/keepers/plan",
    });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "Failed to build keeper plan" });
    expect(logError).toHaveBeenCalledWith(
      err,
      "[keepers] failed to build keeper plan"
    );
  });

  it("does not log an error on success", async () => {
    const app = buildApp();
    const logError = vi.spyOn(app.log, "error");
    vi.mocked(handleGetKeeperPlan).mockResolvedValue({
      status: 200,
      body: { vaults: [] },
    });

    await app.inject({ method: "GET", url: "/api/v1/keepers/plan" });
    expect(logError).not.toHaveBeenCalled();
  });

  it("rejects non-GET methods", async () => {
    const app = buildApp();
    const post = await app.inject({
      method: "POST",
      url: "/api/v1/keepers/plan",
    });
    expect(post.statusCode).toBe(404);
    expect(handleGetKeeperPlan).not.toHaveBeenCalled();
  });

  it("guards the plan behind CRON_SECRET", async () => {
    const app = buildApp();
    const prev = process.env.CRON_SECRET;
    const prevEnv = process.env.VERCEL_ENV;
    try {
      delete process.env.CRON_SECRET;
      process.env.VERCEL_ENV = "production";
      const unconfigured = await app.inject({
        method: "GET",
        url: "/api/v1/keepers/plan",
      });
      expect(unconfigured.statusCode).toBe(503);
      expect(handleGetKeeperPlan).not.toHaveBeenCalled();

      process.env.CRON_SECRET = "test-cron-secret";
      const unauth = await app.inject({
        method: "GET",
        url: "/api/v1/keepers/plan",
        headers: { authorization: "Bearer wrong-secret" },
      });
      expect(unauth.statusCode).toBe(401);
      expect(handleGetKeeperPlan).not.toHaveBeenCalled();
    } finally {
      if (prev === undefined) {
        delete process.env.CRON_SECRET;
      } else {
        process.env.CRON_SECRET = prev;
      }
      if (prevEnv === undefined) {
        delete process.env.VERCEL_ENV;
      } else {
        process.env.VERCEL_ENV = prevEnv;
      }
    }
  });
});

describe("GET /api/v1/keepers/doctor", () => {
  it("returns 503 when CRON_SECRET is not configured", async () => {
    const app = buildApp();
    const prev = process.env.CRON_SECRET;
    const prevEnv = process.env.VERCEL_ENV;
    try {
      delete process.env.CRON_SECRET;
      process.env.VERCEL_ENV = "production";
      const res = await app.inject({
        method: "GET",
        url: "/api/v1/keepers/doctor",
      });
      expect(res.statusCode).toBe(503);
      expect(handleGetKeeperDoctor).not.toHaveBeenCalled();
    } finally {
      if (prev === undefined) {
        delete process.env.CRON_SECRET;
      } else {
        process.env.CRON_SECRET = prev;
      }
      if (prevEnv === undefined) {
        delete process.env.VERCEL_ENV;
      } else {
        process.env.VERCEL_ENV = prevEnv;
      }
    }
  });

  it("returns 500 and logs when the doctor run fails", async () => {
    const app = buildApp();
    const logError = vi.spyOn(app.log, "error");
    const err = new Error("doctor exploded");
    vi.mocked(handleGetKeeperDoctor).mockResolvedValue({
      status: 500,
      body: { error: "Failed to run keeper doctor" },
      error: err,
    });
    const prev = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "test-cron-secret";
    try {
      const res = await app.inject({
        method: "GET",
        url: "/api/v1/keepers/doctor",
        headers: { authorization: "Bearer test-cron-secret" },
      });
      expect(res.statusCode).toBe(500);
      expect(logError).toHaveBeenCalledWith(
        err,
        "[keepers] failed to run keeper doctor"
      );
    } finally {
      if (prev === undefined) {
        delete process.env.CRON_SECRET;
      } else {
        process.env.CRON_SECRET = prev;
      }
    }
  });

  it("returns 200 with the keeper doctor report and forwards query params", async () => {
    const app = buildApp();
    const body = {
      keeper: "alert",
      network: "testnet",
      checkedAt: "2026-01-01T00:00:00.000Z",
      status: "pass",
      ok: true,
      checks: [],
      blockedReasons: [],
    };
    vi.mocked(handleGetKeeperDoctor).mockResolvedValue({ status: 200, body });

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/keepers/doctor?keeper=alert&probe=webhook",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(body);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(handleGetKeeperDoctor).toHaveBeenCalledWith({
      keeper: "alert",
      probe: "webhook",
    });
  });

  it("enforces CRON_SECRET bearer auth when configured", async () => {
    const app = buildApp();
    const prev = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "test-cron-secret";
    try {
      const unauth = await app.inject({
        method: "GET",
        url: "/api/v1/keepers/doctor?keeper=alert",
      });
      expect(unauth.statusCode).toBe(401);
      expect(handleGetKeeperDoctor).not.toHaveBeenCalled();

      vi.mocked(handleGetKeeperDoctor).mockResolvedValue({
        status: 200,
        body: { ok: true },
      });
      const auth = await app.inject({
        method: "GET",
        url: "/api/v1/keepers/doctor?keeper=alert",
        headers: { authorization: "Bearer test-cron-secret" },
      });
      expect(auth.statusCode).toBe(200);
    } finally {
      if (prev === undefined) {
        delete process.env.CRON_SECRET;
      } else {
        process.env.CRON_SECRET = prev;
      }
    }
  });
});

describe("GET /api/v1/admin/governance", () => {
  it("passes the session header through, uncached", async () => {
    const app = buildApp();
    vi.mocked(handleGetGovernanceState).mockResolvedValue({
      status: 200,
      body: { migration: null },
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/admin/governance",
      headers: { authorization: "Bearer t" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(handleGetGovernanceState).toHaveBeenCalledWith("Bearer t");
  });

  it("returns the auth failure for a non-admin", async () => {
    vi.mocked(handleGetGovernanceState).mockResolvedValue({
      status: 403,
      body: { error: "Admin access required" },
    });
    const res = await buildApp().inject({
      method: "GET",
      url: "/api/v1/admin/governance",
    });
    expect(res.statusCode).toBe(403);
  });

  it("rejects POST with 405 and Allow: GET", async () => {
    const res = await buildApp().inject({
      method: "POST",
      url: "/api/v1/admin/governance",
    });
    expect(res.statusCode).toBe(405);
    expect(res.headers["allow"]).toBe("GET");
  });
});

describe("GET /api/v1/admin/treasury", () => {
  it("passes the session header and query through, uncached", async () => {
    const app = buildApp();
    vi.mocked(handleGetTreasurySummary).mockResolvedValue({
      status: 200,
      body: { treasury: "GTREASURY" },
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/admin/treasury?startLedger=7",
      headers: { authorization: "Bearer t" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(handleGetTreasurySummary).toHaveBeenCalledWith(
      "Bearer t",
      expect.objectContaining({ startLedger: "7" })
    );
  });

  it("returns the auth failure", async () => {
    const app = buildApp();
    vi.mocked(handleGetTreasurySummary).mockResolvedValue({
      status: 401,
      body: { error: "Admin authentication required" },
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/admin/treasury",
    });
    expect(res.statusCode).toBe(401);
  });

  it("rejects POST with 405 and Allow: GET", async () => {
    const res = await buildApp().inject({
      method: "POST",
      url: "/api/v1/admin/treasury",
    });
    expect(res.statusCode).toBe(405);
    expect(res.headers["allow"]).toBe("GET");
  });
});
