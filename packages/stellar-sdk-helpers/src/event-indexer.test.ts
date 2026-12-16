import { describe, expect, it, vi } from "vitest";

import {
  EVENT_INDEX_RUN_DEADLINE_MS,
  accountEventIndexKey,
  createInMemoryEventIndexStore,
  createUpstashEventIndexStore,
  eventCaller,
  eventCursorKey,
  eventIndexKey,
  loadEventIndexStore,
  parseEventIndexStartLedger,
  runEventIndexer,
  type EventIndexStore,
} from "./event-indexer";
import type { KeeperLogger } from "./keeper-retry";
import type { VaultEvent, VaultEventsPage } from "./vault-events";

function logger(): KeeperLogger {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

const NETWORK = "testnet";
const VAULT = "CAIQBVLBIUWQGE6DQUHDMZ2QWI7QP6KTCN7GP2BIZ6JZC4ES47JO4SSM";
const CALLER = "GC7MCAT5QBXWXOUDN57SFAM3T353J7KMNVDRK4J5ZSILUJVRL7M3OUIN";
const OTHER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const TIMESTAMP = new Date("2026-08-27T20:00:00Z");

function deposit(id: string, ledger: number, caller = CALLER): VaultEvent {
  return {
    id,
    ledgerSequence: ledger,
    transactionHash: `tx-${id}`,
    timestamp: TIMESTAMP,
    type: "deposit",
    caller,
    amount: "500",
    adapterSharesCredited: "490",
    sharesMinted: "480",
  };
}

function withdraw(id: string, ledger: number, caller = CALLER): VaultEvent {
  return {
    id,
    ledgerSequence: ledger,
    transactionHash: `tx-${id}`,
    timestamp: TIMESTAMP,
    type: "withdraw",
    caller,
    shares: "12",
    usdcOut: "11",
  };
}

function paused(id: string, ledger: number): VaultEvent {
  return {
    id,
    ledgerSequence: ledger,
    transactionHash: `tx-${id}`,
    timestamp: TIMESTAMP,
    type: "paused",
    paused: true,
  };
}

function page(events: VaultEvent[], nextCursor?: string): VaultEventsPage {
  return { events, ...(nextCursor ? { nextCursor } : {}) };
}

function recordedPages(): VaultEventsPage[] {
  return [
    page([deposit("d1", 10), withdraw("w1", 11)], "cursor-1"),
    page([paused("p1", 12), deposit("d2", 13, OTHER)], "cursor-2"),
    page([deposit("d3", 14)]),
  ];
}

async function dumpStore(store: EventIndexStore): Promise<string> {
  const events = await store.rangeEvents(eventIndexKey(NETWORK, VAULT));
  const callerIds = await store.listAccountEventIds(
    accountEventIndexKey(NETWORK, VAULT, CALLER)
  );
  const otherIds = await store.listAccountEventIds(
    accountEventIndexKey(NETWORK, VAULT, OTHER)
  );
  const cursor = await store.getCursor(eventCursorKey(NETWORK, VAULT));
  return JSON.stringify({ events, callerIds, otherIds, cursor });
}

function runWith(
  store: EventIndexStore,
  pages: () => VaultEventsPage[],
  overrides: Partial<Parameters<typeof runEventIndexer>[0]> = {}
) {
  const queue = pages();
  const fetchPage = vi.fn(async () => queue.shift() ?? page([]));
  const result = runEventIndexer({
    store,
    network: NETWORK,
    vault: VAULT,
    fetchPage,
    getLatestLedger: async () => 1_000,
    logger: logger(),
    startLedger: 100,
    ...overrides,
  });
  return { fetchPage, result };
}

describe("key layout", () => {
  it("names the event, account and cursor keys from the issue", () => {
    expect(eventIndexKey("testnet", "CVAULT")).toBe(
      "meridian:events:testnet:CVAULT"
    );
    expect(accountEventIndexKey("mainnet", "CVAULT", "GABC")).toBe(
      "meridian:events:mainnet:CVAULT:account:GABC"
    );
    expect(eventCursorKey("testnet", "CVAULT")).toBe(
      "meridian:events:cursor:testnet:CVAULT"
    );
  });
});

describe("eventCaller", () => {
  it("returns the caller of a user event and null for an admin event", () => {
    expect(eventCaller(deposit("d1", 1))).toBe(CALLER);
    expect(eventCaller(paused("p1", 2))).toBeNull();
  });
});

describe("parseEventIndexStartLedger", () => {
  it("accepts a positive safe integer and rejects anything else", () => {
    expect(parseEventIndexStartLedger(undefined)).toBeNull();
    expect(parseEventIndexStartLedger("  ")).toBeNull();
    expect(parseEventIndexStartLedger("0")).toBeNull();
    expect(parseEventIndexStartLedger("-3")).toBeNull();
    expect(parseEventIndexStartLedger("12.5")).toBeNull();
    expect(parseEventIndexStartLedger("abc")).toBeNull();
    expect(parseEventIndexStartLedger(" 123 ")).toBe(123);
  });
});

describe("createInMemoryEventIndexStore", () => {
  it("stores an event once and treats a replayed id as a no-op", async () => {
    const store = createInMemoryEventIndexStore();
    const key = eventIndexKey(NETWORK, VAULT);
    expect(await store.addEvent(key, deposit("d1", 10), 10)).toBe(true);
    expect(await store.addEvent(key, deposit("d1", 10), 10)).toBe(false);
    // Same id, different payload: the first stored copy wins, it is not
    // overwritten by a replay.
    expect(await store.addEvent(key, withdraw("d1", 10), 10)).toBe(false);
    expect(await store.countEvents(key)).toBe(1);
    expect((await store.rangeEvents(key))[0]).toMatchObject({
      type: "deposit",
      amount: "500",
    });
  });

  it("orders events and account ids by ledger sequence", async () => {
    const store = createInMemoryEventIndexStore();
    const key = eventIndexKey(NETWORK, VAULT);
    await store.addEvent(key, deposit("d3", 30), 30);
    await store.addEvent(key, deposit("d1", 10), 10);
    await store.addEvent(key, deposit("d2", 20), 20);
    expect((await store.rangeEvents(key)).map((e) => e.id)).toEqual([
      "d1",
      "d2",
      "d3",
    ]);
    expect(
      (await store.rangeEvents(key, { fromLedger: 15, toLedger: 25 })).map(
        (e) => e.id
      )
    ).toEqual(["d2"]);
    expect(
      (await store.rangeEvents(key, { limit: 2 })).map((e) => e.id)
    ).toEqual(["d1", "d2"]);

    const account = accountEventIndexKey(NETWORK, VAULT, CALLER);
    await store.addAccountEvent(account, "d3", 30);
    await store.addAccountEvent(account, "d1", 10);
    expect(await store.listAccountEventIds(account)).toEqual(["d1", "d3"]);
    expect(await store.listAccountEventIds(account, 1)).toEqual(["d1"]);
  });

  it("keeps one cursor per vault", async () => {
    const store = createInMemoryEventIndexStore();
    expect(await store.getCursor("c")).toBeNull();
    await store.setCursor("c", "cursor-1");
    expect(await store.getCursor("c")).toBe("cursor-1");
    expect(await store.getCursor("other")).toBeNull();
  });
});

describe("runEventIndexer", () => {
  it("stores pages from the start ledger and saves the cursor after each page", async () => {
    const store = createInMemoryEventIndexStore();
    const { fetchPage, result } = runWith(store, recordedPages);
    const out = await result;

    expect(fetchPage).toHaveBeenNthCalledWith(1, {
      startLedger: 100,
      endLedger: 1_000,
      pageSize: 200,
    });
    expect(fetchPage).toHaveBeenNthCalledWith(2, {
      cursor: "cursor-1",
      pageSize: 200,
    });
    expect(fetchPage).toHaveBeenNthCalledWith(3, {
      cursor: "cursor-2",
      pageSize: 200,
    });
    expect(out).toMatchObject({
      pages: 3,
      fetched: 5,
      stored: 5,
      skipped: 0,
      startCursor: null,
      cursor: "cursor-2",
      lastLedger: 14,
      deadlineReached: false,
      hasMore: false,
      failures: [],
    });
    expect(await store.getCursor(eventCursorKey(NETWORK, VAULT))).toBe(
      "cursor-2"
    );
    expect(
      await store.listAccountEventIds(
        accountEventIndexKey(NETWORK, VAULT, CALLER)
      )
    ).toEqual(["d1", "w1", "d3"]);
    expect(
      await store.listAccountEventIds(
        accountEventIndexKey(NETWORK, VAULT, OTHER)
      )
    ).toEqual(["d2"]);
    // The admin event has no caller, so it lands in no account set.
    expect(await store.countEvents(eventIndexKey(NETWORK, VAULT))).toBe(5);
  });

  it("resumes from the stored cursor on the next call", async () => {
    const store = createInMemoryEventIndexStore();
    await store.setCursor(eventCursorKey(NETWORK, VAULT), "stored-cursor");
    const { fetchPage, result } = runWith(store, recordedPages);
    await result;
    expect(fetchPage).toHaveBeenNthCalledWith(1, {
      cursor: "stored-cursor",
      pageSize: 200,
    });
  });

  it("stores identical data when the same range is replayed", async () => {
    const store = createInMemoryEventIndexStore();

    const first = await runWith(store, recordedPages).result;
    const afterFirst = await dumpStore(store);

    // Rewind the cursor to force a full replay of the same range.
    await store.setCursor(eventCursorKey(NETWORK, VAULT), "");
    const second = await runWith(store, recordedPages).result;
    const afterSecond = await dumpStore(store);

    expect(first.stored).toBe(5);
    expect(afterSecond).toBe(afterFirst);
    expect(second).toMatchObject({ stored: 0, skipped: 5 });
    expect(await store.countEvents(eventIndexKey(NETWORK, VAULT))).toBe(5);
  });

  it("stops before the first page when the deadline has already passed", async () => {
    const store = createInMemoryEventIndexStore();
    const { fetchPage, result } = runWith(store, recordedPages, {
      deadlineAt: 0,
      clock: () => 5,
    });
    const out = await result;
    expect(fetchPage).not.toHaveBeenCalled();
    expect(out).toMatchObject({ pages: 0, deadlineReached: true });
  });

  it("stops at the deadline after a stored page and keeps its cursor", async () => {
    const store = createInMemoryEventIndexStore();
    let now = 0;
    const queue = recordedPages();
    const fetchPage = vi.fn(async () => {
      now = EVENT_INDEX_RUN_DEADLINE_MS + 1;
      return queue.shift() ?? page([]);
    });
    const out = await runEventIndexer({
      store,
      network: NETWORK,
      vault: VAULT,
      fetchPage,
      getLatestLedger: async () => 1_000,
      logger: logger(),
      startLedger: 100,
      clock: () => now,
    });

    expect(fetchPage).toHaveBeenCalledOnce();
    expect(out).toMatchObject({
      pages: 1,
      stored: 2,
      cursor: "cursor-1",
      deadlineReached: true,
      hasMore: true,
    });
    expect(await store.getCursor(eventCursorKey(NETWORK, VAULT))).toBe(
      "cursor-1"
    );
  });

  it("stops once a page reaches the latest ledger", async () => {
    const store = createInMemoryEventIndexStore();
    const { fetchPage, result } = runWith(
      store,
      () => [page([deposit("tip", 1_000)], "cursor-1")],
      { getLatestLedger: async () => 1_000 }
    );
    const out = await result;
    expect(fetchPage).toHaveBeenCalledOnce();
    expect(out).toMatchObject({ pages: 1, stored: 1, hasMore: false });
  });

  it("keeps the cursor on the previous page when a store write fails", async () => {
    const base = createInMemoryEventIndexStore();
    const store: EventIndexStore = {
      ...base,
      async addEvent(key, event, ledger) {
        if (event.id === "boom") throw new Error("redis down");
        return base.addEvent(key, event, ledger);
      },
    };
    const { result } = runWith(store, () => [
      page([deposit("d1", 10), deposit("boom", 11)], "cursor-1"),
    ]);
    const out = await result;
    expect(out.failures).toEqual(["redis down"]);
    expect(out.stored).toBe(1);
    expect(out.cursor).toBeNull();
    expect(await base.getCursor(eventCursorKey(NETWORK, VAULT))).toBeNull();
    expect(await base.countEvents(eventIndexKey(NETWORK, VAULT))).toBe(1);
  });

  it("reports a failed page without advancing the cursor", async () => {
    const store = createInMemoryEventIndexStore();
    const fetchPage = vi
      .fn()
      .mockRejectedValueOnce(new Error("rpc down"))
      .mockResolvedValue(page([]));
    const out = await runEventIndexer({
      store,
      network: NETWORK,
      vault: VAULT,
      fetchPage,
      getLatestLedger: async () => 1_000,
      logger: logger(),
      startLedger: 100,
    });
    expect(out.failures).toEqual(["rpc down"]);
    expect(out.cursor).toBeNull();
    expect(out.pages).toBe(0);
  });
});

describe("createUpstashEventIndexStore", () => {
  function fakeUpstash(results: unknown[]) {
    const calls: unknown[][] = [];
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ result: results.shift() ?? null }));
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  }

  it("writes events with ZADD NX and reads them back by score", async () => {
    const { calls, fetchImpl } = fakeUpstash([
      1,
      [JSON.stringify(deposit("d1", 10)), "not-json"],
      2,
    ]);
    const store = createUpstashEventIndexStore({
      url: "https://r.example/",
      token: "t",
      fetchImpl,
    });

    expect(await store.addEvent("k", deposit("d1", 10), 10)).toBe(true);
    const events = await store.rangeEvents("k", {
      fromLedger: 5,
      toLedger: 15,
      limit: 100,
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      id: "d1",
      timestamp: TIMESTAMP,
      type: "deposit",
    });
    expect(await store.countEvents("k")).toBe(2);
    expect(calls[0]).toEqual([
      "ZADD",
      "k",
      "NX",
      10,
      JSON.stringify(deposit("d1", 10)),
    ]);
    expect(calls[1]).toEqual(["ZRANGEBYSCORE", "k", 5, 15, "LIMIT", 0, 100]);
    expect(calls[2]).toEqual(["ZCARD", "k"]);
  });

  it("reports a replayed ZADD as not newly stored", async () => {
    const { fetchImpl } = fakeUpstash([0]);
    const store = createUpstashEventIndexStore({
      url: "https://r.example",
      token: "t",
      fetchImpl,
    });
    expect(await store.addEvent("k", deposit("d1", 10), 10)).toBe(false);
  });

  it("indexes callers and cursors as plain sorted-set and string commands", async () => {
    const { calls, fetchImpl } = fakeUpstash([
      1,
      ["e1", "e2"],
      "cursor-1",
      "cursor-1",
      null,
    ]);
    const store = createUpstashEventIndexStore({
      url: "https://r.example",
      token: "t",
      fetchImpl,
    });
    await store.addAccountEvent("a", "e1", 5);
    expect(await store.listAccountEventIds("a")).toEqual(["e1", "e2"]);
    await store.setCursor("c", "cursor-1");
    expect(await store.getCursor("c")).toBe("cursor-1");
    expect(await store.getCursor("missing")).toBeNull();
    expect(calls[0]).toEqual(["ZADD", "a", 5, "e1"]);
    expect(calls[1]).toEqual(["ZRANGE", "a", 0, -1]);
    expect(calls[2]).toEqual(["SET", "c", "cursor-1"]);
    expect(calls[3]).toEqual(["GET", "c"]);
    expect(calls[4]).toEqual(["GET", "missing"]);
  });

  it("round-trips an unknown event whose raw payload holds a BigInt", async () => {
    const members: string[] = [];
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const args = JSON.parse(String(init?.body)) as unknown[];
      if (args[0] === "ZADD") {
        members.push(String(args[args.length - 1]));
        return new Response(JSON.stringify({ result: 1 }));
      }
      if (args[0] === "ZRANGEBYSCORE") {
        return new Response(JSON.stringify({ result: [...members] }));
      }
      return new Response(JSON.stringify({ result: null }));
    }) as unknown as typeof fetch;
    const store = createUpstashEventIndexStore({
      url: "https://r.example",
      token: "t",
      fetchImpl,
    });
    const unknown = {
      id: "u1",
      ledgerSequence: 7,
      transactionHash: "tx-u1",
      type: "unknown",
      raw: { id: "u1", ledger: 7, value: 123n },
    } as unknown as VaultEvent;

    await store.addEvent("k", unknown, 7);
    const [read] = await store.rangeEvents("k");
    expect((read as unknown as { raw: unknown }).raw).toEqual({
      id: "u1",
      ledger: 7,
      value: "123",
    });
  });

  it("surfaces HTTP and Redis errors", async () => {
    const httpFail = vi.fn(
      async () => new Response("no", { status: 500 })
    ) as unknown as typeof fetch;
    const redisFail = vi.fn(
      async () => new Response(JSON.stringify({ error: "WRONGTYPE" }))
    ) as unknown as typeof fetch;
    await expect(
      createUpstashEventIndexStore({
        url: "https://r.example",
        token: "t",
        fetchImpl: httpFail,
      }).countEvents("k")
    ).rejects.toThrow("HTTP 500");
    await expect(
      createUpstashEventIndexStore({
        url: "https://r.example",
        token: "t",
        fetchImpl: redisFail,
      }).countEvents("k")
    ).rejects.toThrow("WRONGTYPE");
  });
});

describe("loadEventIndexStore", () => {
  it("loads Upstash from either credential naming scheme", async () => {
    for (const [urlKey, tokenKey] of [
      ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"],
      [
        "UPSTASH_REDIS_REST_KV_REST_API_URL",
        "UPSTASH_REDIS_REST_KV_REST_API_TOKEN",
      ],
    ] as const) {
      const log = logger();
      const fetchImpl = vi.fn<typeof fetch>(
        async () => new Response(JSON.stringify({ result: 0 }))
      );
      const store = loadEventIndexStore(
        {
          [urlKey]: "https://r.example",
          [tokenKey]: "token",
          VERCEL_ENV: "production",
        },
        { logger: log, fetchImpl }
      );
      await store.countEvents("k");
      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(log.info).not.toHaveBeenCalled();
      expect(log.warn).not.toHaveBeenCalled();
    }
  });

  it("falls back to the in-memory store, warning only when deployed", async () => {
    for (const vercelEnv of [undefined, "production"]) {
      const log = logger();
      const store = loadEventIndexStore(
        { VERCEL_ENV: vercelEnv },
        { logger: log }
      );
      await store.addEvent("k", deposit("d1", 1), 1);
      expect(await store.countEvents("k")).toBe(1);
      if (vercelEnv) {
        expect(log.warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
          store: "in-memory",
          env: vercelEnv,
        });
      } else {
        expect(log.info).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
          store: "in-memory",
        });
      }
    }
  });
});
