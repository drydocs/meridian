import { APP_NETWORK } from "@meridian/shared";
import { KNOWN_POOLS } from "@meridian/stellar-sdk-helpers";

export interface CoordinatorVault {
  id: string;
  contractId: string;
  asset: string;
}

export type CoordinatorVaultSelection =
  | { ok: true; vault: CoordinatorVault }
  | { ok: false; status: 400 | 404; error: string };

/**
 * Returns every Meridian coordinator vault configured with a contractId on the
 * active network.
 */
export function resolveCoordinatorVaults(): CoordinatorVault[] {
  const pools =
    APP_NETWORK.network === "testnet"
      ? KNOWN_POOLS.testnet
      : KNOWN_POOLS.mainnet;
  return Object.values(pools)
    .filter(
      (pool): pool is typeof pool & { contractId: string } =>
        pool.protocol === "meridian" && Boolean(pool.contractId)
    )
    .map((pool) => ({
      id: pool.id,
      contractId: pool.contractId,
      asset: pool.asset ?? "",
    }));
}

/**
 * Returns the Meridian coordinator vault matching `id` in KNOWN_POOLS for the
 * active network, or null if no such vault is configured.
 */
export function resolveCoordinatorVault(id: string): CoordinatorVault | null {
  return resolveCoordinatorVaults().find((vault) => vault.id === id) ?? null;
}

/**
 * Resolves a requested vault id for admin and public vault routes:
 * - An explicit id is matched against configured Meridian vaults (404 if unknown).
 * - A missing/blank id resolves to the sole configured vault when exactly one
 *   Meridian vault exists (backwards compatibility for single-vault clients),
 *   returns 400 when multiple Meridian vaults exist, and 404 when none exist.
 */
export function selectCoordinatorVault(
  vaultId?: string | null
): CoordinatorVaultSelection {
  const trimmed = typeof vaultId === "string" ? vaultId.trim() : "";
  if (trimmed) {
    const vault = resolveCoordinatorVault(trimmed);
    if (!vault) {
      return {
        ok: false,
        status: 404,
        error: `Unknown vault: ${trimmed}`,
      };
    }
    return { ok: true, vault };
  }

  const vaults = resolveCoordinatorVaults();
  if (vaults.length === 1) {
    return { ok: true, vault: vaults[0]! };
  }
  if (vaults.length === 0) {
    return {
      ok: false,
      status: 404,
      error: "No Meridian coordinator vault configured for this network",
    };
  }
  return {
    ok: false,
    status: 400,
    error: "vault is required",
  };
}
