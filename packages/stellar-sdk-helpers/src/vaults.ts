import { PoolV2 } from "@blend-capital/blend-sdk";
import {
  getStellarStablecoinPools,
  assessPoolRisk,
  type RiskLevel,
  type DefiLlamaPool,
} from "./defilamma";
import { KNOWN_POOLS, type KnownPoolMeta } from "./known-pools";
import {
  APP_NETWORK,
  STELLAR_NETWORKS,
  withRaceTimeout,
} from "@meridian/shared";
import { simulateView } from "./tx";
import { toBigInt } from "./internal";
import { readServer, resolveRpcUrls } from "./rpc-pool";
import {
  getCachedVaults,
  getCachedVaultsStale,
  setCachedVaults,
  getBreakerFailures,
  incrementBreakerFailures,
  clearBreakerFailures,
  openBreaker,
  wasBreakerOpen,
} from "./vault-cache";

export interface ApiVault {
  id: string;
  protocol: "blend" | "defindex" | "meridian";
  asset: string;
  name: string;
  label: string;
  apy: number;
  tvl: number;
  userBalance: number;
  riskLevel: RiskLevel;
}

// TTL matches the CDN s-maxage on the vaults endpoint (60 s). The in-process
// cache covers warm invocations. `vault-cache.ts` mirrors the same TTL in
// Upstash so cold starts share results across serverless instances.
const CACHE_TTL_MS = 60_000;

/** Number of consecutive upstream failures before the circuit breaker opens. */
const BREAKER_TRIP_THRESHOLD = 3;

let vaultCache: { vaults: ApiVault[]; expiresAt: number } | null = null;

/** Clears the in-memory vault cache. Exposed for tests only. */
export function clearVaultCache(): void {
  vaultCache = null;
}

/** Returns true if a valid cached result exists in L1 and will be returned by fetchAllVaults. */
export function isVaultCacheWarm(): boolean {
  return vaultCache !== null && Date.now() < vaultCache.expiresAt;
}

export interface FetchVaultsResult {
  vaults: ApiVault[];
  cached: boolean;
  /** True when the payload was served from a stale cache due to an upstream failure. */
  stale?: boolean;
  /** Age of the stale cache entry in seconds. Present only when stale is true. */
  cacheAgeSeconds?: number;
}

interface VaultNetworkConfig {
  rpc: string;
  rpcUrls: string[];
  passphrase: string;
}

/**
 * Returns the RPC URL, ordered failover URLs, and passphrase for `network`,
 * preferring `APP_NETWORK` when it matches the requested network so
 * environment overrides are respected.
 */
function getNetworkConfig(network: "mainnet" | "testnet"): VaultNetworkConfig {
  if (APP_NETWORK.network === network) {
    return {
      rpc: APP_NETWORK.rpcUrl,
      rpcUrls: resolveRpcUrls(APP_NETWORK),
      passphrase: APP_NETWORK.passphrase,
    };
  }
  const fallback = STELLAR_NETWORKS[network];
  return {
    rpc: fallback.rpcUrl,
    rpcUrls: resolveRpcUrls(fallback),
    passphrase: fallback.passphrase,
  };
}

/**
 * Reads the live supply APY for the Blend pool at `poolId`, matching the
 * reserve for `assetId`. Returns 0 if the pool has no such reserve.
 */
async function fetchBlendApy(
  network: VaultNetworkConfig,
  poolId: string,
  assetId: string
): Promise<number> {
  const pool = await readServer(
    network.rpcUrls,
    (_server, url) =>
      withRaceTimeout(
        () => PoolV2.load({ rpc: url, passphrase: network.passphrase }, poolId),
        10_000,
        "Blend RPC"
      ),
    { timeoutMs: 10_000 }
  );
  const reserve = pool.reserves.get(assetId);
  return reserve ? Number((reserve.estSupplyApy * 100).toFixed(2)) : 0;
}

/**
 * Discovers the live APY for a Meridian coordinator vault by reading its
 * active adapter's underlying protocol on-chain (get_adapter -> get_pool /
 * get_protocol) rather than tracking it in config. This makes rate discovery
 * self-updating if the adapter is ever swapped via `set_adapter`: there is no
 * config entry that could drift out of sync with the actual deployment.
 *
 * DeFindex has no live-rate SDK integration wired up yet, so vaults backed by
 * a DefindexAdapter report apy: 0 until that is added. Any adapter protocol
 * this function doesn't recognise also reports apy: 0 rather than throwing,
 * so a future protocol degrades gracefully (TVL is unaffected) until its
 * rate-fetching branch is added here.
 */
async function fetchMeridianApy(
  network: VaultNetworkConfig,
  vaultId: string,
  assetId: string
): Promise<number> {
  const adapterId = (await readServer(
    network.rpcUrls,
    (server) =>
      simulateView(server, vaultId, network.passphrase, "get_adapter"),
    { timeoutMs: 10_000 }
  )) as string;

  if (!adapterId) return 0;

  const [poolId, protocol] = (await Promise.all([
    readServer(
      network.rpcUrls,
      (server) =>
        simulateView(server, adapterId, network.passphrase, "get_pool"),
      { timeoutMs: 10_000 }
    ),
    readServer(
      network.rpcUrls,
      (server) =>
        simulateView(server, adapterId, network.passphrase, "get_protocol"),
      { timeoutMs: 10_000 }
    ),
  ])) as [string, string];

  if (protocol === "blend") {
    return fetchBlendApy(network, poolId, assetId);
  }

  return 0;
}

/**
 * Reads the on-chain state for a Meridian coordinator vault: reads
 * get_total_assets for TVL and discovers its active adapter's APY via
 * fetchMeridianApy. Returns null if contractId or assetId is missing.
 */
async function fetchMeridianVault(
  network: VaultNetworkConfig,
  meta: KnownPoolMeta
): Promise<ApiVault | null> {
  if (!meta.contractId || !meta.assetId) return null;
  const [totalAssetsRaw, apy] = await Promise.all([
    readServer(
      network.rpcUrls,
      (server) =>
        simulateView(
          server,
          meta.contractId!,
          network.passphrase,
          "get_total_assets"
        ),
      { timeoutMs: 10_000 }
    ),
    fetchMeridianApy(network, meta.contractId!, meta.assetId!),
  ]);
  const tvl = Math.round(Number(toBigInt(totalAssetsRaw)) / 1e7);
  return {
    ...meta,
    asset: meta.asset ?? "USDC",
    apy,
    tvl,
    userBalance: 0,
    riskLevel: "safe",
  };
}

/**
 * Query each pool in KNOWN_POOLS.testnet on-chain and return its TVL and APY.
 * Blend pools use PoolV2.load directly; Meridian coordinator vaults read
 * get_total_assets for TVL and discover their active adapter's protocol
 * on-chain for APY (see fetchMeridianApy). Adding a new testnet pool only
 * requires a new entry in KNOWN_POOLS.testnet.
 */
async function fetchTestnetVaults(): Promise<ApiVault[]> {
  const network = getNetworkConfig("testnet");
  const vaults: ApiVault[] = [];

  for (const meta of Object.values(KNOWN_POOLS.testnet)) {
    if (meta.protocol === "blend") {
      const pool = await readServer(
        network.rpcUrls,
        (_server, url) =>
          withRaceTimeout(
            () =>
              PoolV2.load(
                { rpc: url, passphrase: network.passphrase },
                meta.contractId
              ),
            10_000,
            "Blend RPC"
          ),
        { timeoutMs: 10_000 }
      );
      const reserve = pool.reserves.get(meta.assetId);
      const tvl = reserve ? Math.round(Number(reserve.totalSupply()) / 1e7) : 0;
      const apy = reserve ? Number((reserve.estSupplyApy * 100).toFixed(2)) : 0;
      vaults.push({ ...meta, apy, tvl, userBalance: 0, riskLevel: "safe" });
    } else if (meta.protocol === "meridian") {
      const vault = await fetchMeridianVault(network, meta);
      if (vault) vaults.push(vault);
    }
  }

  return vaults;
}

/**
 * Fetches vaults for the given network, returning both the vaults and a boolean
 * indicating whether the result was served from cache (L1 in-process or L2 shared).
 * Mainnet results are cached for 60 s; testnet results are always fresh.
 *
 * When all upstream sources fail (DeFiLlama and RPC both down), serves the last
 * known shared payload from the shadow cache with stale=true and cacheAgeSeconds.
 *
 * A short-lived circuit breaker trips after BREAKER_TRIP_THRESHOLD consecutive
 * upstream failures, skipping live fetches for the breaker window and serving
 * the stale cache immediately. The breaker clears after a successful probe.
 */
export async function fetchVaultsWithCache(
  network: "mainnet" | "testnet" = APP_NETWORK.network
): Promise<FetchVaultsResult> {
  if (network === "testnet") {
    const vaults = await fetchTestnetVaults();
    return { vaults, cached: false };
  }

  const now = Date.now();
  // L1: warm in-process cache (same Lambda instance).
  if (vaultCache && now < vaultCache.expiresAt) {
    return { vaults: vaultCache.vaults, cached: true };
  }

  // L2: shared Upstash cache that survives cold starts across invocations (#811).
  const shared = await getCachedVaults(network);
  if (shared && shared.length > 0) {
    vaultCache = { vaults: shared, expiresAt: now + CACHE_TTL_MS };
    return { vaults: shared, cached: true };
  }

  // Circuit breaker: if the breaker is open, skip live fetches and serve
  // the last known stale payload from the shadow cache immediately.
  const breakerCount = await getBreakerFailures(network);
  if (breakerCount >= BREAKER_TRIP_THRESHOLD) {
    console.warn(
      `[vaults] circuit breaker open (${breakerCount} failures); serving stale cache`
    );
    const staleResult = await getCachedVaultsStale(network);
    if (staleResult && staleResult.vaults.length > 0) {
      return {
        vaults: staleResult.vaults,
        cached: false,
        stale: true,
        ...(staleResult.cacheAgeSeconds !== null && {
          cacheAgeSeconds: staleResult.cacheAgeSeconds,
        }),
      };
    }
    // No shadow cache available — fall through to live fetch as a last resort.
  }

  const net = getNetworkConfig("mainnet");

  const meridianMetas = Object.values(KNOWN_POOLS.mainnet).filter(
    (meta) => meta.protocol === "meridian"
  );

  let meridianReadFailed = false;
  let defiLlamaFailed = false;

  const [meridianVaultsRaw, poolsResult] = await Promise.all([
    Promise.all(
      meridianMetas.map((meta) =>
        fetchMeridianVault(net, meta).catch((err) => {
          meridianReadFailed = true;
          console.warn(
            "[vaults] failed to read Meridian vault on-chain, serving cached value:",
            meta.id,
            err
          );
          return vaultCache?.vaults.find((v) => v.id === meta.id) ?? null;
        })
      )
    ),
    getStellarStablecoinPools().catch((err) => {
      defiLlamaFailed = true;
      console.warn("[vaults] failed to fetch DeFiLlama pools:", err);
      return [] as DefiLlamaPool[];
    }),
  ]);
  const meridianVaults = meridianVaultsRaw.filter(
    (v): v is ApiVault => v !== null
  );
  const pools = poolsResult;

  const llamaVaults: ApiVault[] = [];
  for (const pool of pools) {
    const meta = KNOWN_POOLS.mainnet[pool.pool];
    if (!meta) {
      console.warn(
        "[vaults] unknown DeFiLlama pool, skipping:",
        pool.pool,
        pool.project,
        pool.symbol
      );
      continue;
    }
    // Prevent duplicate if a Meridian vault ever appears in DeFiLlama
    if (meridianVaults.some((v) => v.id === meta.id)) continue;
    llamaVaults.push({
      ...meta,
      asset: pool.symbol,
      apy: Number(pool.apy.toFixed(2)),
      tvl: Math.round(pool.tvlUsd),
      userBalance: 0,
      riskLevel: assessPoolRisk(pool),
    });
  }

  // When DeFiLlama returns no usable pools (likely a transient blip),
  // recover third-party pools from stale cache if available.
  const resolvedLlamaVaults =
    llamaVaults.length > 0
      ? llamaVaults
      : (vaultCache?.vaults.filter((v) => v.protocol !== "meridian") ?? []);

  const vaults: ApiVault[] = [...meridianVaults, ...resolvedLlamaVaults];

  // Determine whether the upstream fetch was a total failure: both sources
  // failed and we have no live data at all.
  const totalUpstreamFailure = meridianReadFailed && defiLlamaFailed;

  if (totalUpstreamFailure) {
    console.warn("[vaults] both upstream sources failed");
    if (await wasBreakerOpen(network)) {
      // The window expired and this probe failed too: reopen at once.
      await openBreaker(network, BREAKER_TRIP_THRESHOLD);
    } else {
      const failures = await incrementBreakerFailures(network);
      if (failures !== null && failures >= BREAKER_TRIP_THRESHOLD) {
        await openBreaker(network, failures);
      }
    }

    // Serve the last known stale payload from the shadow cache.
    const staleResult = await getCachedVaultsStale(network);
    if (staleResult && staleResult.vaults.length > 0) {
      return {
        vaults: staleResult.vaults,
        cached: false,
        stale: true,
        ...(staleResult.cacheAgeSeconds !== null && {
          cacheAgeSeconds: staleResult.cacheAgeSeconds,
        }),
      };
    }

    // Last resort: use whatever the in-process cache held.
    if (vaultCache) {
      return { vaults: vaultCache.vaults, cached: false, stale: true };
    }

    // Nothing to serve. Report the outage instead of a stale empty list.
    throw new Error(
      "Vault data unavailable: upstream failed and no cached copy exists"
    );
  }

  if (vaults.length > 0) {
    // A failed read must not cache an incomplete list or renew stale data;
    // leave both cache layers untouched so the next call retries.
    if (!meridianReadFailed) {
      vaultCache = { vaults, expiresAt: now + CACHE_TTL_MS };
      // Best-effort shared write; failures must not block the response.
      await setCachedVaults(network, vaults);
      // Successful probe: clear the circuit breaker.
      await clearBreakerFailures(network);
    }
    return { vaults, cached: false };
  }

  return { vaults: vaultCache?.vaults ?? [], cached: false };
}

/**
 * Fetch vaults for the given network. On mainnet, pulls live APY/TVL from
 * DeFiLlama for third-party pools, reads live Meridian coordinator vault(s)
 * on-chain directly (equivalent to the testnet branch), and matches against
 * KNOWN_POOLS.mainnet. On testnet, queries pools on-chain directly
 * (DeFiLlama does not index testnet).
 * Mainnet results are cached for 60 s; testnet results are always fresh.
 */
export async function fetchAllVaults(
  network: "mainnet" | "testnet" = APP_NETWORK.network
): Promise<ApiVault[]> {
  const result = await fetchVaultsWithCache(network);
  return result.vaults;
}
