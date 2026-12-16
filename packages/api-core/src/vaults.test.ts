import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@meridian/stellar-sdk-helpers", () => ({
  fetchVaultsWithCache: vi.fn(async () => ({
    vaults: [{ id: "blend-usdc-fixed", protocol: "blend", asset: "USDC" }],
    cached: false,
  })),
  fetchAllVaults: vi.fn(async () => [
    { id: "blend-usdc-fixed", protocol: "blend", asset: "USDC" },
  ]),
  selectBestVault: vi.fn(() => ({ id: "blend-usdc-fixed" })),
  isVaultCacheWarm: vi.fn(() => false),
}));

import { handleGetVaults, handleGetVaultById } from "./vaults";
import {
  fetchVaultsWithCache,
  fetchAllVaults,
  selectBestVault,
} from "@meridian/stellar-sdk-helpers";

beforeEach(() => vi.clearAllMocks());

describe("handleGetVaults", () => {
  it("returns the vault list with recommendedVaultId, recommendedVaultIds, and cached flag", async () => {
    const result = await handleGetVaults();
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      vaults: [{ id: "blend-usdc-fixed" }],
      recommendedVaultId: "blend-usdc-fixed",
      recommendedVaultIds: { USDC: "blend-usdc-fixed" },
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
    expect(result.body).toMatchObject({
      recommendedVaultId: null,
      recommendedVaultIds: { USDC: null },
    });
  });

  it("computes recommendedVaultIds per asset and keeps recommendedVaultId for USDC", async () => {
    const usdcVault = {
      id: "meridian-usdc",
      protocol: "meridian" as const,
      asset: "USDC",
      name: "Meridian USDC",
      label: "Meridian USDC",
      apy: 5,
      tvl: 1000,
      userBalance: 0,
      riskLevel: "safe" as const,
    };
    const eurcVault = {
      id: "meridian-eurc",
      protocol: "meridian" as const,
      asset: "EURC",
      name: "Meridian EURC",
      label: "Meridian EURC",
      apy: 8,
      tvl: 1000,
      userBalance: 0,
      riskLevel: "safe" as const,
    };
    vi.mocked(fetchVaultsWithCache).mockResolvedValueOnce({
      vaults: [usdcVault, eurcVault],
      cached: false,
    });
    vi.mocked(selectBestVault).mockImplementation((vaults, opts) => {
      return vaults.find((v) => v.asset === opts.asset) ?? null;
    });

    const result = await handleGetVaults();
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      recommendedVaultId: "meridian-usdc",
      recommendedVaultIds: {
        USDC: "meridian-usdc",
        EURC: "meridian-eurc",
      },
    });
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
