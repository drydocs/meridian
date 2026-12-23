import { describe, it, expect, vi, afterEach } from "vitest";
import type { VercelRequest, VercelResponse } from "@vercel/node";

vi.mock("@meridian/stellar-sdk-helpers", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>();
  return {
    ...actual,
    // The header under test doesn't depend on vault contents, and the real
    // fetch would reach Stellar RPC / DeFiLlama from a unit test.
    fetchAllVaults: vi.fn(async () => [
      {
        id: "meridian-usdc",
        protocol: "meridian",
        asset: "USDC",
        name: "Meridian",
        label: "USDC Vault",
        apy: 5,
        tvl: 1000,
        userBalance: 0,
        riskLevel: "safe",
      },
    ]),
  };
});

const fakeReq = (obj: object) =>
  ({ headers: {}, ...obj }) as unknown as VercelRequest;

interface FakeRes {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
  status(code: number): FakeRes;
  json(payload: unknown): FakeRes;
  send(payload: string): FakeRes;
  setHeader(key: string, value: string): void;
}

function makeRes(): FakeRes & VercelResponse {
  const r: FakeRes = {
    statusCode: 200,
    body: undefined,
    headers: {},
    status(code: number) {
      r.statusCode = code;
      return r;
    },
    json(payload: unknown) {
      r.body = payload;
      return r;
    },
    send(payload: string) {
      r.body = JSON.parse(payload);
      return r;
    },
    setHeader(key: string, value: string) {
      r.headers[key] = value;
    },
  };
  return r as unknown as FakeRes & VercelResponse;
}

const MAINNET_CACHE_HEADER = "public, s-maxage=60, stale-while-revalidate=300";

// APP_NETWORK is resolved from STELLAR_NETWORK once, at @meridian/shared
// module load, so each network case needs a fresh module graph rather than a
// mutated constant.
const savedNetwork = process.env.STELLAR_NETWORK;

afterEach(() => {
  if (savedNetwork === undefined) delete process.env.STELLAR_NETWORK;
  else process.env.STELLAR_NETWORK = savedNetwork;
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("vaultReadCacheControl", () => {
  it("caches mainnet vault reads at the CDN", async () => {
    delete process.env.STELLAR_NETWORK;
    vi.resetModules();
    const { vaultReadCacheControl } = await import("../_lib/middleware.js");
    expect(vaultReadCacheControl()).toBe(MAINNET_CACHE_HEADER);
  }, 30000);

  it("serves testnet vault reads uncached", async () => {
    process.env.STELLAR_NETWORK = "testnet";
    vi.resetModules();
    const { vaultReadCacheControl } = await import("../_lib/middleware.js");
    expect(vaultReadCacheControl()).toBe("no-store");
  }, 15000);
});

// #1051: the detail endpoint used to answer with
// `public, s-maxage=60, stale-while-revalidate=300` on every network, so a
// testnet deposit was invisible behind the CDN for up to a minute while the
// list endpoint (already no-store on testnet) showed the new balance.
describe("GET /api/v1/vaults/:vaultId on testnet (#1051)", () => {
  it("serves a 200 single-vault read with no-store", async () => {
    process.env.STELLAR_NETWORK = "testnet";
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    vi.stubEnv("UPSTASH_REDIS_REST_KV_REST_API_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_KV_REST_API_TOKEN", "");
    vi.resetModules();
    const { default: handler } = await import("../v1/vaults/[vaultId]");
    const res = makeRes();
    await handler(
      fakeReq({ method: "GET", query: { vaultId: "meridian-usdc" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.headers["Cache-Control"]).toBe("no-store");
  });
});

describe("GET /api/v1/vaults shared cache entries (#1772)", () => {
  const REST_URL = "https://vault-read-cache-test.upstash.io";
  const VAULT = {
    id: "meridian-usdc",
    protocol: "meridian",
    asset: "USDC",
    name: "Meridian",
    label: "USDC Vault",
    apy: 5,
    tvl: 1000,
    userBalance: 0,
    riskLevel: "safe",
  };
  const { apy: _apy, ...VAULT_WITHOUT_APY } = VAULT;

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /**
   * Serves `entries` as the Redis contents. The breaker is open, so the
   * handler treats upstream as down and goes from the primary entry straight
   * to the shadow entry.
   */
  async function setup(
    entries: (keys: {
      primary: string;
      shadow: string;
    }) => Record<string, unknown>
  ) {
    delete process.env.STELLAR_NETWORK;
    vi.resetModules();
    // The rate limiter reads the credentials at import and the vault cache on
    // every call, so importing first keeps the limiter off the fake store.
    const { default: handler } = await import("../v1/vaults/index");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", REST_URL);
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test-token");
    const helpers = await import("@meridian/stellar-sdk-helpers");
    // resetModules does not reach the built package, so drop its L1 cache.
    helpers.clearVaultCache();
    const store: Record<string, string> = {
      [helpers.vaultBreakerKey("mainnet")]: "3",
    };
    const seeded = entries({
      primary: helpers.vaultCacheKey("mainnet"),
      shadow: helpers.vaultShadowKey("mainnet"),
    });
    for (const [key, value] of Object.entries(seeded)) {
      store[key] = JSON.stringify(value);
    }
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        if (String(url) !== REST_URL) throw new Error("upstream down");
        const [command, key] = JSON.parse(String(init?.body)) as string[];
        const result = command === "TTL" ? 3000 : (store[key!] ?? null);
        return new Response(JSON.stringify({ result }), { status: 200 });
      })
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const getVaults = async () => {
      const res = makeRes();
      await handler(fakeReq({ method: "GET", query: {} }), res);
      return res;
    };
    return { helpers, errorSpy, getVaults };
  }

  it("serves a valid primary entry", async () => {
    const { getVaults } = await setup(({ primary }) => ({
      [primary]: [VAULT],
    }));

    const res = await getVaults();

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ vaults: [VAULT], cached: true });
  });

  it("ignores lists written under an earlier key version", async () => {
    const { helpers } = await setup(() => ({
      "vault-cache:mainnet": [VAULT],
      "vault-cache-shadow:mainnet": [VAULT],
      "vault-cache:v0:mainnet": [VAULT],
      "vault-cache-shadow:v0:mainnet": [VAULT],
    }));

    expect(await helpers.getCachedVaults("mainnet")).toBeNull();
    expect(await helpers.getCachedVaultsStale("mainnet")).toBeNull();
  });

  it("skips a primary entry with a malformed element, logs it once, and serves the valid shadow entry during an outage", async () => {
    const { errorSpy, getVaults } = await setup(({ primary, shadow }) => ({
      [primary]: [VAULT, VAULT_WITHOUT_APY],
      [shadow]: [VAULT],
    }));

    const res = await getVaults();

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      vaults: [VAULT],
      cached: false,
      stale: true,
      cacheAgeSeconds: 600,
    });
    const logged = errorSpy.mock.calls.filter(([message]) =>
      String(message).includes("[vault-cache]")
    );
    expect(logged).toHaveLength(1);
    expect(String(logged[0]![0])).toContain("1.apy");
  });

  it("never serves a shadow entry with a malformed element", async () => {
    const { helpers, errorSpy } = await setup(({ shadow }) => ({
      [shadow]: [VAULT, VAULT_WITHOUT_APY],
    }));

    expect(await helpers.getCachedVaultsStale("mainnet")).toBeNull();
    expect(errorSpy).toHaveBeenCalledOnce();
  });
});
