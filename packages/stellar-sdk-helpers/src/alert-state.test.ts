import { describe, it, expect, vi } from "vitest";
import {
  alertDeliveredKey,
  createInMemoryAlertStateStore,
  createUpstashAlertStateStore,
  loadAlertStateStore,
  probeUpstashAlertStateStore,
} from "./alert-state";
import type { KeeperLogger } from "./keeper-retry";

const logger = (): KeeperLogger => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
});

function upstash(results: unknown[]) {
  const fetchImpl = vi.fn(async () => ({
    ok: true,
    json: async () => ({ result: results.shift() }),
  })) as unknown as typeof fetch;
  const store = createUpstashAlertStateStore({
    url: "https://redis.example/",
    token: "token",
    fetchImpl,
  });
  return { store, fetchImpl: fetchImpl as unknown as ReturnType<typeof vi.fn> };
}

const bodyOf = (fetchImpl: ReturnType<typeof vi.fn>, call = 0) =>
  JSON.parse(fetchImpl.mock.calls[call]![1].body as string) as unknown[];

describe("alertDeliveredKey", () => {
  it("builds a namespaced key and uses a placeholder for a missing hash", () => {
    const parts = {
      network: "testnet",
      vaultContractId: "CVAULT",
      ledgerSequence: 300,
      eventIndex: 2,
    };
    expect(alertDeliveredKey({ ...parts, txHash: "ABC" })).toBe(
      "meridian:keeper:alert:delivered:testnet:CVAULT:300:ABC:2"
    );
    expect(alertDeliveredKey({ ...parts, txHash: undefined })).toBe(
      "meridian:keeper:alert:delivered:testnet:CVAULT:300:-:2"
    );
  });
});

describe("createInMemoryAlertStateStore", () => {
  it("advances the cursor only when the expected value still matches", async () => {
    const store = createInMemoryAlertStateStore();
    expect(await store.getCursor("k")).toBeNull();
    expect(await store.advanceCursor("k", null, 10)).toBe(true);
    expect(await store.advanceCursor("k", null, 20)).toBe(false);
    expect(await store.advanceCursor("k", 10, 20)).toBe(true);
    expect(await store.getCursor("k")).toBe(20);
  });

  it("tracks delivered events", async () => {
    const store = createInMemoryAlertStateStore();
    expect(await store.isDelivered("e")).toBe(false);
    await store.markDelivered("e");
    expect(await store.isDelivered("e")).toBe(true);
  });
});

describe("createUpstashAlertStateStore", () => {
  it("reads the cursor as a number and treats anything else as missing", async () => {
    const { store, fetchImpl } = upstash(["42", null, "nope"]);
    expect(await store.getCursor("k")).toBe(42);
    expect(await store.getCursor("k")).toBeNull();
    expect(await store.getCursor("k")).toBeNull();
    expect(fetchImpl.mock.calls[0]![0]).toBe("https://redis.example");
    expect(bodyOf(fetchImpl)).toEqual(["GET", "k"]);
  });

  it("advances the cursor with a compare-and-set script", async () => {
    const { store, fetchImpl } = upstash([1, 0]);
    expect(await store.advanceCursor("k", 5, 9)).toBe(true);
    expect(await store.advanceCursor("k", null, 9)).toBe(false);
    expect(bodyOf(fetchImpl, 0).slice(2)).toEqual([1, "k", "5", "9"]);
    expect(bodyOf(fetchImpl, 1).slice(2)).toEqual([1, "k", "", "9"]);
  });

  it("checks and records delivered events with an expiry", async () => {
    const { store, fetchImpl } = upstash([1, 0, "OK"]);
    expect(await store.isDelivered("e")).toBe(true);
    expect(await store.isDelivered("e")).toBe(false);
    await store.markDelivered("e");
    expect(bodyOf(fetchImpl, 2)).toEqual(["SET", "e", "1", "EX", 604800]);
  });

  it("surfaces HTTP and Redis errors", async () => {
    const http = createUpstashAlertStateStore({
      url: "https://redis.example",
      token: "t",
      fetchImpl: (async () => ({ ok: false, status: 503 })) as never,
    });
    await expect(http.getCursor("k")).rejects.toThrow(/HTTP 503/);
    const redis = createUpstashAlertStateStore({
      url: "https://redis.example",
      token: "t",
      fetchImpl: (async () => ({
        ok: true,
        json: async () => ({ error: "boom" }),
      })) as never,
    });
    await expect(redis.getCursor("k")).rejects.toThrow(/boom/);
  });
});

describe("loadAlertStateStore", () => {
  it("uses Upstash when both variables are set", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ result: "7" }),
    }));
    const store = loadAlertStateStore(
      {
        UPSTASH_REDIS_REST_KV_REST_API_URL: "https://redis.example",
        UPSTASH_REDIS_REST_KV_REST_API_TOKEN: "token",
      },
      { logger: logger(), fetchImpl: fetchImpl as never, timeoutMs: 100 }
    );
    expect(await store.getCursor("k")).toBe(7);
    expect(fetchImpl).toHaveBeenCalled();
  });

  it("falls back to memory, warning only on deployed environments", () => {
    const local = logger();
    loadAlertStateStore({}, { logger: local });
    expect(local.info).toHaveBeenCalled();
    expect(local.warn).not.toHaveBeenCalled();

    const deployed = logger();
    loadAlertStateStore({ VERCEL_ENV: "production" }, { logger: deployed });
    expect(deployed.warn).toHaveBeenCalled();
  });
});

describe("probeUpstashAlertStateStore", () => {
  function probeFetch(readBack?: (key: string) => unknown, status = 200) {
    const sent: unknown[][] = [];
    const values = new Map<string, unknown>();
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const args = JSON.parse(init.body as string) as unknown[];
      sent.push(args);
      if (status !== 200) return { ok: false, status };
      const [op, key, value] = args as [string, string, unknown];
      if (op === "SET") {
        values.set(key, value);
        return { ok: true, json: async () => ({ result: "OK" }) };
      }
      if (op === "GET") {
        const stored = readBack ? readBack(key) : values.get(key);
        return { ok: true, json: async () => ({ result: stored }) };
      }
      values.delete(key);
      return { ok: true, json: async () => ({ result: 1 }) };
    }) as unknown as typeof fetch;
    return { fetchImpl, sent };
  }

  it("writes, reads back, and deletes a throwaway key on the trimmed URL", async () => {
    const { fetchImpl, sent } = probeFetch();
    await probeUpstashAlertStateStore({
      url: "https://redis.example//",
      token: "token",
      network: "testnet",
      fetchImpl,
    });
    expect(sent.map((args) => args[0])).toEqual(["SET", "GET", "DEL"]);
    const key = sent[0]![1] as string;
    expect(key).toMatch(/^meridian:keeper:alert:doctor-probe:testnet:/);
    expect(sent[2]).toEqual(["DEL", key]);
    expect(vi.mocked(fetchImpl).mock.calls[0]![0]).toBe(
      "https://redis.example"
    );
  });

  it("still deletes the probe key when the read back mismatches", async () => {
    const { fetchImpl, sent } = probeFetch(() => "something-else");
    await expect(
      probeUpstashAlertStateStore({
        url: "https://redis.example",
        token: "token",
        network: "testnet",
        fetchImpl,
      })
    ).rejects.toThrow(/readback mismatch/);
    expect(sent.at(-1)![0]).toBe("DEL");
  });

  it("reports a readback mismatch when GET returns no result", async () => {
    const { fetchImpl, sent } = probeFetch(() => undefined);
    await expect(
      probeUpstashAlertStateStore({
        url: "https://redis.example",
        token: "token",
        network: "testnet",
        fetchImpl,
      })
    ).rejects.toThrow(/readback mismatch/);
    expect(sent.at(-1)![0]).toBe("DEL");
  });

  it("builds a timestamp-based probe key when crypto.randomUUID is unavailable", async () => {
    vi.stubGlobal("crypto", {});
    try {
      const { fetchImpl, sent } = probeFetch();
      await probeUpstashAlertStateStore({
        url: "https://redis.example",
        token: "token",
        network: "testnet",
        fetchImpl,
      });
      expect(sent.map((args) => args[0])).toEqual(["SET", "GET", "DEL"]);
      expect(sent[0]![1]).toMatch(
        /^meridian:keeper:alert:doctor-probe:testnet:\d+-[0-9a-f]+$/
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("surfaces an HTTP failure on the first write", async () => {
    const { fetchImpl } = probeFetch(undefined, 500);
    await expect(
      probeUpstashAlertStateStore({
        url: "https://redis.example",
        token: "token",
        network: "testnet",
        fetchImpl,
      })
    ).rejects.toThrow(/HTTP 500/);
  });

  it("surfaces a Redis error body", async () => {
    const fetchImpl = (async () => ({
      ok: true,
      json: async () => ({ error: "ERR denied" }),
    })) as never;
    await expect(
      probeUpstashAlertStateStore({
        url: "https://redis.example",
        token: "token",
        network: "testnet",
        fetchImpl,
      })
    ).rejects.toThrow(/Upstash Redis error: ERR denied/);
  });
});
