import { describe, it, expect, vi } from "vitest";
import {
  IDEMPOTENCY_CLAIM_TTL_SECONDS,
  IDEMPOTENCY_TTL_SECONDS,
  createInMemoryIdempotencyStore,
  createUpstashIdempotencyStore,
  loadIdempotencyStore,
  runIdempotently,
  type IdempotencyStore,
} from "./idempotency";
import type { RouteResult } from "./types";

const ok = (body: unknown = { xdr: "XDR", fee: "100" }): RouteResult => ({
  status: 200,
  body,
});

function setup(store: IdempotencyStore = createInMemoryIdempotencyStore()) {
  const execute = vi.fn(async () => ok());
  const run = (
    body: unknown,
    key: string | null = "key-1",
    fn: () => Promise<RouteResult> = execute
  ) =>
    runIdempotently(
      "deposit",
      body,
      { ...(key !== null && { idempotencyKey: key }), store },
      fn
    );
  return { store, execute, run };
}

describe("runIdempotently", () => {
  it("runs normally and never touches the store without a key", async () => {
    const store = {
      claim: vi.fn(),
      get: vi.fn(),
      set: vi.fn(),
      delete: vi.fn(),
    };
    const { execute, run } = setup(store);

    await expect(run({ a: 1 }, null)).resolves.toEqual(ok());
    expect(execute).toHaveBeenCalledOnce();
    expect(store.claim).not.toHaveBeenCalled();
  });

  it.each(["", "has space", "a/b", "x".repeat(256), "é"])(
    "rejects the invalid key %j with 400",
    async (key) => {
      const { execute, run } = setup();
      const result = await run({ a: 1 }, key);
      expect(result.status).toBe(400);
      expect(execute).not.toHaveBeenCalled();
    }
  );

  it("replays the first response for the same key and body", async () => {
    const { execute, run } = setup();

    const first = await run({ amount: "5", vaultId: "v" });
    // Same body, different property order.
    const second = await run({ vaultId: "v", amount: "5" });

    expect(second).toEqual(first);
    expect(execute).toHaveBeenCalledOnce();
  });

  it("returns 409 when the key is reused with a different body", async () => {
    const { execute, run } = setup();
    await run({ amount: "5" });

    const result = await run({ amount: "6" });

    expect(result.status).toBe(409);
    expect(result.body).toEqual({
      error: "Idempotency-Key was already used with a different request",
    });
    expect(execute).toHaveBeenCalledOnce();
  });

  it("keeps keys apart per route", async () => {
    const store = createInMemoryIdempotencyStore();
    const execute = vi.fn(async () => ok());
    await runIdempotently(
      "deposit",
      {},
      { idempotencyKey: "k", store },
      execute
    );
    await runIdempotently(
      "withdraw",
      {},
      { idempotencyKey: "k", store },
      execute
    );
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("serializes concurrent requests behind the claim", async () => {
    const { execute, run } = setup();
    let release!: () => void;
    execute.mockImplementationOnce(
      () =>
        new Promise<RouteResult>((resolve) => {
          release = () => resolve(ok());
        })
    );

    const first = run({ a: 1 });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
    const concurrent = await run({ a: 1 });
    release();
    await first;
    const afterwards = await run({ a: 1 });

    expect(concurrent.status).toBe(409);
    expect(concurrent.body).toEqual({
      error: "A request with this Idempotency-Key is still processing",
    });
    expect(afterwards).toEqual(ok());
    expect(execute).toHaveBeenCalledOnce();
  });

  it("stores a 202 response so a retry never submits again", async () => {
    const { execute, run } = setup();
    execute.mockResolvedValueOnce({
      status: 202,
      body: { hash: "H", status: "PENDING" },
    });

    await run({ a: 1 });
    const replay = await run({ a: 1 });

    expect(replay).toEqual({
      status: 202,
      body: { hash: "H", status: "PENDING" },
    });
    expect(execute).toHaveBeenCalledOnce();
  });

  it.each([400, 500, 503])(
    "releases the key after a %s so the same key can retry",
    async (status) => {
      const { execute, run } = setup();
      execute.mockResolvedValueOnce({ status, body: { error: "nope" } });

      expect((await run({ a: 1 })).status).toBe(status);
      const retry = await run({ a: 1 });

      expect(retry).toEqual(ok());
      expect(execute).toHaveBeenCalledTimes(2);
    }
  );

  it("releases the key and rethrows when the work throws", async () => {
    const { execute, run } = setup();
    execute.mockRejectedValueOnce(new Error("boom"));

    await expect(run({ a: 1 })).rejects.toThrow("boom");
    await expect(run({ a: 1 })).resolves.toEqual(ok());
  });

  it("still rethrows when releasing the key also fails", async () => {
    const store = createInMemoryIdempotencyStore();
    store.delete = vi.fn(async () => {
      throw new Error("down");
    });
    const { run } = setup(store);

    await expect(
      run({ a: 1 }, "key-1", async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
  });

  it("returns the real response even if recording it fails", async () => {
    const store = createInMemoryIdempotencyStore();
    store.set = vi.fn(async () => {
      throw new Error("down");
    });
    const { run } = setup(store);

    await expect(run({ a: 1 })).resolves.toEqual(ok());
  });

  it("returns the real response even if releasing after a failure fails", async () => {
    const store = createInMemoryIdempotencyStore();
    store.delete = vi.fn(async () => {
      throw new Error("down");
    });
    const { run } = setup(store);

    const failure = { status: 500, body: { error: "x" } };
    await expect(run({ a: 1 }, "key-1", async () => failure)).resolves.toEqual(
      failure
    );
  });

  it("replays nothing once the retention window passes", async () => {
    let now = 1_000_000;
    const store = createInMemoryIdempotencyStore(() => now);
    const { execute, run } = setup(store);

    await run({ a: 1 });
    now += (IDEMPOTENCY_TTL_SECONDS - 1) * 1000;
    await run({ a: 1 });
    expect(execute).toHaveBeenCalledOnce();

    now += 2000;
    await run({ a: 1 });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("frees a claim whose request never finished", async () => {
    let now = 0;
    const store = createInMemoryIdempotencyStore(() => now);
    const { execute, run } = setup(store);
    execute.mockImplementationOnce(() => new Promise<RouteResult>(() => {}));
    void run({ a: 1 });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());

    now += IDEMPOTENCY_CLAIM_TTL_SECONDS * 1000 + 1;
    await expect(run({ a: 1 })).resolves.toEqual(ok());
  });

  describe("store outage", () => {
    it("refuses the request with 503 when the claim fails", async () => {
      const store = createInMemoryIdempotencyStore();
      store.claim = vi.fn(async () => {
        throw new Error("redis down");
      });
      const { execute, run } = setup(store);

      const result = await run({ a: 1 });

      expect(result.status).toBe(503);
      expect(result.error).toMatchObject({ name: "IdempotencyStoreError" });
      expect(execute).not.toHaveBeenCalled();
    });

    it("refuses the request with 503 when the store is not configured", async () => {
      vi.stubEnv("VERCEL_ENV", "production");
      vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
      vi.stubEnv("UPSTASH_REDIS_REST_KV_REST_API_URL", "");
      try {
        const execute = vi.fn(async () => ok());
        const result = await runIdempotently(
          "deposit",
          {},
          { idempotencyKey: "k" },
          execute
        );
        expect(result.status).toBe(503);
        expect(execute).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it.each([
      "not json",
      "null",
      JSON.stringify({ state: "completed", requestHash: "h" }),
    ])(
      "refuses the request with 503 when the stored record is unreadable: %s",
      async (raw) => {
        const store = createInMemoryIdempotencyStore();
        store.claim = vi.fn(async () => false);
        store.get = vi.fn(async () => raw);
        const { execute, run } = setup(store);

        expect((await run({ a: 1 })).status).toBe(503);
        expect(execute).not.toHaveBeenCalled();
      }
    );

    it("refuses the request with 503 when the record vanishes between claim and read", async () => {
      const store = createInMemoryIdempotencyStore();
      store.claim = vi.fn(async () => false);
      store.get = vi.fn(async () => null);
      const { execute, run } = setup(store);

      expect((await run({ a: 1 })).status).toBe(503);
      expect(execute).not.toHaveBeenCalled();
    });
  });
});

describe("createUpstashIdempotencyStore", () => {
  function upstash(results: unknown[]) {
    const fetchImpl = vi.fn(async (..._args: unknown[]) => ({
      ok: true,
      json: async () => ({ result: results.shift() }),
    }));
    const store = createUpstashIdempotencyStore({
      url: "https://redis.example/",
      token: "token",
      fetchImpl: fetchImpl as never,
    });
    const sent = (call: number) =>
      JSON.parse(
        (fetchImpl.mock.calls[call]![1] as { body: string }).body
      ) as unknown[];
    return { store, fetchImpl, sent };
  }

  it("claims atomically with SET NX EX", async () => {
    const { store, fetchImpl, sent } = upstash(["OK", null]);

    expect(await store.claim("k", "v", 90)).toBe(true);
    expect(await store.claim("k", "v", 90)).toBe(false);
    expect(sent(0)).toEqual(["SET", "k", "v", "NX", "EX", 90]);
    expect(fetchImpl.mock.calls[0]![0]).toBe("https://redis.example");
  });

  it("reads, overwrites with an expiry, and deletes", async () => {
    const { store, sent } = upstash(["value", null, "OK", 1]);

    expect(await store.get("k")).toBe("value");
    expect(await store.get("k")).toBeNull();
    await store.set("k", "v", 60);
    await store.delete("k");
    expect(sent(2)).toEqual(["SET", "k", "v", "EX", 60]);
    expect(sent(3)).toEqual(["DEL", "k"]);
  });

  it("surfaces HTTP and Redis errors", async () => {
    const http = createUpstashIdempotencyStore({
      url: "https://redis.example",
      token: "t",
      fetchImpl: (async () => ({ ok: false, status: 503 })) as never,
    });
    await expect(http.get("k")).rejects.toThrow(/HTTP 503/);
    const redis = createUpstashIdempotencyStore({
      url: "https://redis.example",
      token: "t",
      fetchImpl: (async () => ({
        ok: true,
        json: async () => ({ error: "boom" }),
      })) as never,
    });
    await expect(redis.get("k")).rejects.toThrow(/boom/);
  });
});

describe("loadIdempotencyStore", () => {
  it("uses Upstash when both variables are set, including the Vercel names", () => {
    const store = loadIdempotencyStore({
      UPSTASH_REDIS_REST_KV_REST_API_URL: "https://redis.example",
      UPSTASH_REDIS_REST_KV_REST_API_TOKEN: "token",
    });
    expect(store).not.toBe(loadIdempotencyStore({}));
  });

  it("shares one in-memory store across local calls", () => {
    expect(loadIdempotencyStore({})).toBe(loadIdempotencyStore({}));
  });

  it.each([{ VERCEL_ENV: "preview" }, { NODE_ENV: "production" }])(
    "refuses to fall back to memory on %j",
    (env) => {
      expect(() => loadIdempotencyStore(env)).toThrow(/Upstash/);
    }
  );
});
