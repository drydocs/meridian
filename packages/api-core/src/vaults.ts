import { isDefindexConfigured, APP_NETWORK } from "@meridian/shared";
import {
  fetchAllVaults,
  fetchVaultsWithCache,
  selectBestVault,
  selectBestVaultsPerAsset,
} from "@meridian/stellar-sdk-helpers";
import type { RouteResult } from "./types";
import { deadlineResult, withUpstreamDeadline } from "./deadline";

export async function handleGetVaults(): Promise<RouteResult> {
  try {
    const { vaults, cached, stale, cacheAgeSeconds } =
      await withUpstreamDeadline(
        () => fetchVaultsWithCache(APP_NETWORK.network),
        "vault list"
      );
    const best = selectBestVault(vaults, {
      defindexConfigured: isDefindexConfigured(),
    });
    const recommendedVaultIds = selectBestVaultsPerAsset(vaults, {
      defindexConfigured: isDefindexConfigured(),
    });
    return {
      status: 200,
      body: {
        vaults,
        recommendedVaultId: best?.id ?? null,
        recommendedVaultIds,
        updatedAt: new Date().toISOString(),
        cached,
        ...(stale && { stale: true }),
        ...(stale && cacheAgeSeconds !== undefined && { cacheAgeSeconds }),
      },
    };
  } catch (err) {
    return {
      ...deadlineResult(err, "Failed to fetch vaults"),
    };
  }
}

/**
 * Fetches and returns a single vault by ID. Does not validate `vaultId`
 * against the known-pools registry before fetching — callers that want to
 * avoid a wasted fetch for an unrecognized ID (e.g. the Vercel handler, which
 * checks against KNOWN_POOLS to skip fetching for garbage input) should do
 * that check before calling this function.
 */
export async function handleGetVaultById(
  vaultId: string
): Promise<RouteResult> {
  try {
    const vaults = await withUpstreamDeadline(
      () => fetchAllVaults(APP_NETWORK.network),
      "vault read"
    );
    const vault = vaults.find((v) => v.id === vaultId);
    if (!vault) {
      return { status: 404, body: { error: "vault not found", vaultId } };
    }
    return { status: 200, body: vault };
  } catch (err) {
    return {
      ...deadlineResult(err, "Failed to fetch vault"),
    };
  }
}
