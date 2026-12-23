import { describe, it, expect, vi, beforeEach } from "vitest";
import Fastify from "fastify";
import { vaultsRoute } from "../routes/vaults.js";

vi.mock("@meridian/api-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@meridian/api-core")>();
  return {
    ...actual,
    handleGetAdminHistory: vi.fn(),
    handleGetCoordinatorVaults: vi.fn(),
    handleGetPublicVaultState: vi.fn(),
    handleGetVaults: vi.fn(),
  };
});

import {
  handleGetAdminHistory,
  handleGetCoordinatorVaults,
  handleGetPublicVaultState,
  handleGetVaults,
} from "@meridian/api-core";

function buildApp() {
  const app = Fastify({ logger: false });
  app.register(vaultsRoute, { prefix: "/api/v1/vaults" });
  return app;
}

beforeEach(() => vi.clearAllMocks());

describe("GET /api/v1/vaults?view=list", () => {
  it("lists configured Meridian vaults without a session", async () => {
    const body = {
      vaults: [{ id: "meridian-usdc", asset: "USDC", contractId: "CVAULT" }],
    };
    vi.mocked(handleGetCoordinatorVaults).mockReturnValue({
      status: 200,
      body,
    });

    const res = await buildApp().inject({
      method: "GET",
      url: "/api/v1/vaults?view=list",
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(body);
    expect(handleGetCoordinatorVaults).toHaveBeenCalledTimes(1);
    expect(handleGetVaults).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/vaults?view=state", () => {
  it("forwards the vault query parameter to the handler", async () => {
    const body = { adapterId: "CADAPTER", paused: false };
    vi.mocked(handleGetPublicVaultState).mockResolvedValue({
      status: 200,
      body,
    });

    const res = await buildApp().inject({
      method: "GET",
      url: "/api/v1/vaults?view=state&vault=meridian-usdc",
    });

    expect(res.statusCode).toBe(200);
    expect(handleGetPublicVaultState).toHaveBeenCalledWith("meridian-usdc");
  });

  it("serves the coordinator vault state without a session", async () => {
    const body = { adapterId: "CADAPTER", paused: false };
    vi.mocked(handleGetPublicVaultState).mockResolvedValue({
      status: 200,
      body,
    });

    const res = await buildApp().inject({
      method: "GET",
      url: "/api/v1/vaults?view=state",
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(body);
    expect(res.headers["cache-control"]).toBe(
      "public, s-maxage=10, stale-while-revalidate=30"
    );
    expect(handleGetVaults).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/vaults?view=history", () => {
  it("serves the admin action history without a session", async () => {
    const body = { vaultId: "meridian-usdc", actions: [], nextCursor: null };
    vi.mocked(handleGetAdminHistory).mockResolvedValue({ status: 200, body });

    const res = await buildApp().inject({
      method: "GET",
      url: "/api/v1/vaults?view=history&vaultId=meridian-usdc&cursor=abc",
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(body);
    expect(res.headers["cache-control"]).toBe(
      "public, s-maxage=30, stale-while-revalidate=120"
    );
    expect(handleGetAdminHistory).toHaveBeenCalledWith("meridian-usdc", "abc");
  });

  it("forwards undefined when vault is omitted so the handler applies single-vault fallback or 400", async () => {
    vi.mocked(handleGetAdminHistory).mockResolvedValue({
      status: 400,
      body: { error: "vault is required" },
    });

    const res = await buildApp().inject({
      method: "GET",
      url: "/api/v1/vaults?view=history",
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "vault is required" });
    expect(handleGetAdminHistory).toHaveBeenCalledWith(undefined, undefined);
  });

  it("rejects a repeated cursor without calling the handler", async () => {
    const res = await buildApp().inject({
      method: "GET",
      url: "/api/v1/vaults?view=history&vaultId=meridian-usdc&cursor=a&cursor=b",
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: "Invalid cursor",
      vaultId: "meridian-usdc",
    });
    expect(handleGetAdminHistory).not.toHaveBeenCalled();
  });

  it("returns the handler error status and logs the failure", async () => {
    const err = new Error("horizon unavailable");
    vi.mocked(handleGetAdminHistory).mockResolvedValue({
      status: 503,
      body: { error: "Failed to fetch admin history" },
      error: err,
    });

    const res = await buildApp().inject({
      method: "GET",
      url: "/api/v1/vaults?view=history&vaultId=meridian-usdc",
    });

    expect(res.statusCode).toBe(503);
    expect(res.headers["cache-control"]).toBeUndefined();
  });
});
