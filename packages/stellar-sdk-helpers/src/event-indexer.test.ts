import { describe, it, expect, vi } from "vitest";
import {
  createInMemoryEventIndexStore,
  createUpstashEventIndexStore,
  evaluateEventIndexHealth,
  EVENT_INDEX_MAX_HEALTHY_LAG_LEDGERS,
  eventIndexCursorKey,
  loadEventIndexStore,
  parseEventIndexStartLedger,
  reconcileVaultEvents,
  runEventIndexer,
  vaultEventsKey,
  type EventIndexPosition,
  type EventIndexStore,
  type IndexedVaultEvent,
} from "./event-indexer";
import type { KeeperLogger } from "./keeper-retry";

const VAULT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const ALICE = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const BOB = "GBDEVU63Y6NTHJQQZIKVTC23NWLQVP3WJ2RI2OTSJTNYOIGICST6DUXR";

function makeLogger(): KeeperLogger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

const RECORDED_EVENTS: IndexedVaultEvent[] = [
  {
    id: "0000001001-0000000001",
    ledgerSequence: 1001,
    transactionHash: "tx-1",
    timestamp: new Date("2026-01-01T00:00:05.000Z"),
    type: "deposit",
    caller: ALICE,
    amount: "10000000",
    adapterSharesCredited: "10000000",
    sharesMinted: "10000000",
  },
  {
    id: "0000001002-0000000001",
    ledgerSequence: 1002,
    transactionHash: "tx-2",
    timestamp: new Date("2026-01-01T00:00:10.000Z"),
    type: "deposit",
    caller: BOB,
    amount: "5000000",
    adapterSharesCredited: "5000000",
    sharesMinted: "5000000",
  },
  {
    id: "0000001003-0000000001",
    ledgerSequence: 1003,
    transactionHash: "tx-3",
    timestamp: new Date("2026-01-01T00:00:15.000Z"),
    type: "withdraw",
    caller: ALICE,
    shares: "3000000",
    usdcOut: "3000000",
  },
  {
    id: "0000001004-0000000001",
    ledgerSequence: 1004,
    transactionHash: "tx-4",
    timestamp: new Date("2026-01-01T00:00:20.000Z"),
    type: "paused",
    paused: true,
  },
];

describe("event-indexer", () => {
  it("stores events from startLedger, saves cursor after each page, and resumes from saved cursor", async () => {
    const store = createInMemoryEventIndexStore();
    const logger = makeLogger();
    const savedCursors: Array<{ ledger: number; rpcCursor?: string }> = [];
    const origSetCursor = store.setCursor.bind(store);
    store.setCursor = async (network, vault, cursor) => {
      savedCursors.push(cursor);
      return origSetCursor(network, vault, cursor);
    };

    const fetchEventsPage = vi.fn(async (_vault, opts) => {
      if ("cursor" in opts && opts.cursor === "page-2") {
        return { events: RECORDED_EVENTS.slice(2, 4) };
      }
      return { events: RECORDED_EVENTS.slice(0, 2), nextCursor: "page-2" };
    });

    const firstRun = await runEventIndexer({
      store,
      network: "testnet",
      rpcUrl: "https://rpc.example",
      vaults: [VAULT],
      startLedger: 1000,
      pageSize: 2,
      logger,
      getLedgerWindow: async () => ({ oldestLedger: 900, latestLedger: 1010 }),
      fetchEventsPage,
    });

    expect(firstRun.failures).toEqual([]);
    expect(firstRun.vaults[0]?.pagesFetched).toBe(2);
    expect(firstRun.vaults[0]?.eventsStored).toBe(4);
    expect(savedCursors).toEqual([
      { ledger: 1002, rpcCursor: "page-2" },
      { ledger: 1010 },
    ]);
    expect(await store.getCursor("testnet", VAULT)).toEqual({ ledger: 1010 });

    // Next call resumes from ledger 1011.
    const nextFetch = vi.fn(async () => ({ events: [] }));
    await runEventIndexer({
      store,
      network: "testnet",
      rpcUrl: "https://rpc.example",
      vaults: [VAULT],
      startLedger: 1000,
      pageSize: 2,
      logger,
      getLedgerWindow: async () => ({ oldestLedger: 900, latestLedger: 1020 }),
      fetchEventsPage: nextFetch,
    });

    expect(nextFetch).toHaveBeenCalledWith(VAULT, {
      startLedger: 1011,
      endLedger: 1020,
      pageSize: 2,
    });
    expect(await store.getCursor("testnet", VAULT)).toEqual({ ledger: 1020 });
  });

  it("leaves the store byte-for-byte identical when replaying the same range twice", async () => {
    const store = createInMemoryEventIndexStore();
    const logger = makeLogger();
    const fetchEventsPage = vi.fn(async () => ({ events: RECORDED_EVENTS }));

    await runEventIndexer({
      store,
      network: "testnet",
      rpcUrl: "https://rpc.example",
      vaults: [VAULT],
      startLedger: 1000,
      logger,
      getLedgerWindow: async () => ({ oldestLedger: 900, latestLedger: 1010 }),
      fetchEventsPage,
    });
    const afterFirst = store.serialize();

    // Reset cursor to replay the exact same range.
    await store.setCursor("testnet", VAULT, { ledger: 999 });
    const replay = await runEventIndexer({
      store,
      network: "testnet",
      rpcUrl: "https://rpc.example",
      vaults: [VAULT],
      startLedger: 1000,
      logger,
      getLedgerWindow: async () => ({ oldestLedger: 900, latestLedger: 1010 }),
      fetchEventsPage,
    });

    expect(replay.vaults[0]?.eventsStored).toBe(0);
    expect(replay.vaults[0]?.eventsSkipped).toBe(4);
    expect(store.serialize()).toBe(afterFirst);
  });

  it("fails with an error naming the oldest available ledger when startLedger is older than the RPC window", async () => {
    const store = createInMemoryEventIndexStore();
    const logger = makeLogger();

    const result = await runEventIndexer({
      store,
      network: "testnet",
      rpcUrl: "https://rpc.example",
      vaults: [VAULT],
      startLedger: 500,
      logger,
      getLedgerWindow: async () => ({ oldestLedger: 900, latestLedger: 1010 }),
      fetchEventsPage: vi.fn(async () => ({ events: [] })),
    });

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.error).toContain("900");
  });

  it("reconciles deposit/withdraw events against get_total_assets and reports a mismatch when a deposit is removed", async () => {
    const store = createInMemoryEventIndexStore();
    const logger = makeLogger();
    for (const event of RECORDED_EVENTS) {
      await store.putEvent("testnet", VAULT, event);
    }

    // 10_000_000 + 5_000_000 - 3_000_000 = 12_000_000
    const matched = await reconcileVaultEvents({
      store,
      network: "testnet",
      vault: VAULT,
      endTotalAssets: 12_000_000n,
      logger,
    });
    expect(matched.matched).toBe(true);
    expect(matched.netDepositedAssets).toBe("12000000");
    expect(matched.delta).toBe("0");

    // Remove one stored deposit and re-run reconciliation.
    expect(store.deleteEvent("testnet", VAULT, RECORDED_EVENTS[1]!.id)).toBe(
      true
    );
    const mismatched = await reconcileVaultEvents({
      store,
      network: "testnet",
      vault: VAULT,
      endTotalAssets: 12_000_000n,
      logger,
    });
    expect(mismatched.matched).toBe(false);
    expect(mismatched.netDepositedAssets).toBe("7000000");
    expect(mismatched.delta).toBe("5000000");
    expect(logger.error).toHaveBeenCalled();
  });

  it("evaluates index health against the 720-ledger lag threshold", () => {
    expect(
      evaluateEventIndexHealth(1000, 1000 + EVENT_INDEX_MAX_HEALTHY_LAG_LEDGERS)
    ).toEqual({ lagLedgers: 720, healthy: true });
    expect(
      evaluateEventIndexHealth(
        1000,
        1000 + EVENT_INDEX_MAX_HEALTHY_LAG_LEDGERS + 1
      )
    ).toEqual({ lagLedgers: 721, healthy: false });
    expect(evaluateEventIndexHealth(null, 2000)).toEqual({
      lagLedgers: null,
      healthy: false,
    });
  });

  it("parses MERIDIAN_EVENT_INDEX_START_LEDGER", () => {
    expect(parseEventIndexStartLedger({})).toBeUndefined();
    expect(
      parseEventIndexStartLedger({ MERIDIAN_EVENT_INDEX_START_LEDGER: "12345" })
    ).toBe(12345);
    expect(() =>
      parseEventIndexStartLedger({ MERIDIAN_EVENT_INDEX_START_LEDGER: "abc" })
    ).toThrow(/MERIDIAN_EVENT_INDEX_START_LEDGER/);
  });
});

describe("event-indexer listEvents paging", () => {
  it("reads only ledgers after afterLedger as a score range", async () => {
    const fake = createFakeUpstash();
    const events = pagingFixture();
    const cutoff = events[30]!.ledgerSequence;
    const expected = newestFirstIds(
      events.filter((event) => event.ledgerSequence > cutoff)
    );

    for (const store of [
      createInMemoryEventIndexStore(),
      upstashStore(fake.fetchImpl),
    ]) {
      await seedStore(store, events);
      const found = await store.listEvents("testnet", VAULT, {
        afterLedger: cutoff,
      });
      expect(found.map((event) => event.id)).toEqual(expected);
    }

    const ranges = fake.requests
      .filter((r) => r.args[0] === "ZREVRANGEBYSCORE")
      .map((r) => r.args.slice(2, 4));
    expect(ranges).toEqual([["+inf", `(${cutoff}`]]);
  });

  function depositAt(
    ledgerSequence: number,
    id: string,
    caller: string
  ): IndexedVaultEvent {
    return {
      id,
      ledgerSequence,
      transactionHash: `tx-${id}`,
      type: "deposit",
      caller,
      amount: "1000",
      adapterSharesCredited: "1000",
      sharesMinted: "1000",
    };
  }

  it("pages across two events that share a ledger, each returned exactly once in order", async () => {
    const store = createInMemoryEventIndexStore();
    const older = depositAt(2000, "0000002000-0000000001", ALICE);
    const tieLow = depositAt(2001, "0000002001-0000000001", BOB);
    const tieHigh = depositAt(2001, "0000002001-0000000002", ALICE);
    for (const event of [older, tieLow, tieHigh]) {
      await store.putEvent("testnet", VAULT, event);
    }

    const first = await store.listEvents("testnet", VAULT, { limit: 1 });
    expect(first.map((e) => e.id)).toEqual([tieHigh.id]);

    const second = await store.listEvents("testnet", VAULT, {
      limit: 1,
      before: { ledgerSequence: first[0]!.ledgerSequence, id: first[0]!.id },
    });
    expect(second.map((e) => e.id)).toEqual([tieLow.id]);

    const third = await store.listEvents("testnet", VAULT, {
      limit: 1,
      before: { ledgerSequence: second[0]!.ledgerSequence, id: second[0]!.id },
    });
    expect(third.map((e) => e.id)).toEqual([older.id]);

    const fourth = await store.listEvents("testnet", VAULT, {
      limit: 1,
      before: { ledgerSequence: third[0]!.ledgerSequence, id: third[0]!.id },
    });
    expect(fourth).toEqual([]);
  });

  it("pages an account-filtered listing without skipping or repeating events", async () => {
    const store = createInMemoryEventIndexStore();
    const aliceOld = depositAt(3000, "0000003000-0000000001", ALICE);
    const bobMid = depositAt(3001, "0000003001-0000000001", BOB);
    const aliceTie = depositAt(3001, "0000003001-0000000002", ALICE);
    const bobNew = depositAt(3002, "0000003002-0000000001", BOB);
    for (const event of [aliceOld, bobMid, aliceTie, bobNew]) {
      await store.putEvent("testnet", VAULT, event);
    }

    const first = await store.listEvents("testnet", VAULT, {
      account: ALICE,
      limit: 1,
    });
    expect(first.map((e) => e.id)).toEqual([aliceTie.id]);

    const second = await store.listEvents("testnet", VAULT, {
      account: ALICE,
      limit: 1,
      before: { ledgerSequence: first[0]!.ledgerSequence, id: first[0]!.id },
    });
    expect(second.map((e) => e.id)).toEqual([aliceOld.id]);

    const third = await store.listEvents("testnet", VAULT, {
      account: ALICE,
      limit: 1,
      before: { ledgerSequence: second[0]!.ledgerSequence, id: second[0]!.id },
    });
    expect(third).toEqual([]);
  });
});

type FakeRedisState = {
  zsets: Map<string, Map<string, number>>;
  strings: Map<string, string>;
};

type FakeRedisIntercept = (
  args: unknown[],
  run: () => unknown
) => { result?: unknown; error?: string } | undefined;

/** Members of a sorted set in Redis reverse order: score descending, then member bytes descending. */
function newestMembers(state: FakeRedisState, key: string): [string, number][] {
  return [...(state.zsets.get(key)?.entries() ?? [])].sort(
    ([ma, sa], [mb, sb]) => sb - sa || (ma === mb ? 0 : ma > mb ? -1 : 1)
  );
}

function executeRedis(state: FakeRedisState, args: unknown[]): unknown {
  const [command, ...rest] = args as (string | number)[];
  switch (command) {
    case "ZADD": {
      const [key, , score, member] = rest as [string, string, number, string];
      const set = state.zsets.get(key) ?? new Map<string, number>();
      state.zsets.set(key, set);
      if (set.has(member)) return 0;
      set.set(member, Number(score));
      return 1;
    }
    case "ZREVRANGE": {
      return newestMembers(state, rest[0] as string).map(([member]) => member);
    }
    case "ZREVRANGEBYSCORE": {
      const [key, max, min, , , offset, count] = rest as [
        string,
        string | number,
        string | number,
        string,
        string,
        number,
        number,
      ];
      const upper = max === "+inf" ? Number.POSITIVE_INFINITY : Number(max);
      const exclusive = String(min).startsWith("(");
      const lower =
        min === "-inf"
          ? Number.NEGATIVE_INFINITY
          : Number(exclusive ? String(min).slice(1) : min);
      return newestMembers(state, key)
        .filter(
          ([, score]) =>
            score <= upper && (exclusive ? score > lower : score >= lower)
        )
        .slice(offset, offset + count)
        .flatMap(([member, score]) => [member, String(score)]);
    }
    case "GET":
      return state.strings.get(rest[0] as string) ?? null;
    case "SET":
      state.strings.set(rest[0] as string, rest[1] as string);
      return "OK";
    default:
      throw new Error(`unexpected Redis command ${String(command)}`);
  }
}

/**
 * In-memory fake of the Upstash REST endpoint. It accepts the JSON command
 * array the store posts and answers `{ "result": ... }`, or whatever body the
 * optional `intercept` returns.
 */
function createFakeUpstash(intercept?: FakeRedisIntercept) {
  const state: FakeRedisState = { zsets: new Map(), strings: new Map() };
  const requests: {
    url: string;
    headers: Record<string, string>;
    args: unknown[];
  }[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const args = JSON.parse(String(init?.body)) as unknown[];
    requests.push({
      url,
      headers: init?.headers as Record<string, string>,
      args,
    });
    const run = () => executeRedis(state, args);
    const body = intercept?.(args, run) ?? { result: run() };
    return new Response(JSON.stringify(body), { status: 200 });
  });
  return {
    state,
    requests,
    fetchImpl: fetchImpl as unknown as typeof fetch,
  };
}

const UPSTASH_URL = "https://redis.example.upstash.io";
const UPSTASH_TOKEN = "test-token";
const UNINDEXED_ACCOUNT =
  "GDUNINDEXEDACCOUNTFORTESTSONLYXXXXXXXXXXXXXXXXXXXXXXX";

function upstashStore(
  fetchImpl: typeof fetch,
  timeoutMs?: number
): EventIndexStore {
  return createUpstashEventIndexStore({
    url: `${UPSTASH_URL}/`,
    token: UPSTASH_TOKEN,
    fetchImpl,
    ...(timeoutMs !== undefined && { timeoutMs }),
  });
}

/** 61 events over 31 ledgers, so 30 ledgers hold a tied pair. */
function pagingFixture(): IndexedVaultEvent[] {
  return Array.from({ length: 61 }, (_, i): IndexedVaultEvent => {
    const ledgerSequence = 5000 + Math.floor(i / 2);
    const id = `${String(ledgerSequence).padStart(10, "0")}-${String(
      i + 1
    ).padStart(10, "0")}`;
    const caller = i % 3 === 0 ? ALICE : BOB;
    return i % 2 === 0
      ? {
          id,
          ledgerSequence,
          transactionHash: `tx-${i}`,
          type: "deposit",
          caller,
          amount: String(1000 + i),
          adapterSharesCredited: String(1000 + i),
          sharesMinted: String(1000 + i),
        }
      : {
          id,
          ledgerSequence,
          transactionHash: `tx-${i}`,
          type: "withdraw",
          caller,
          shares: String(i),
          usdcOut: String(i),
        };
  });
}

/** Expected newest-first order, computed independently of the store. */
function newestFirstIds(events: IndexedVaultEvent[]): string[] {
  return [...events]
    .sort(
      (a, b) =>
        b.ledgerSequence - a.ledgerSequence ||
        (a.id === b.id ? 0 : a.id > b.id ? -1 : 1)
    )
    .map((event) => event.id);
}

async function seedStore(
  store: EventIndexStore,
  events: IndexedVaultEvent[]
): Promise<void> {
  for (const event of events) {
    await store.putEvent("testnet", VAULT, event);
  }
}

/** Walks every page by passing the last event of each page as `before`. */
async function walkPages(
  store: EventIndexStore,
  limit: number,
  filter: { account?: string; type?: IndexedVaultEvent["type"] } = {}
): Promise<string[][]> {
  const pages: string[][] = [];
  let before: EventIndexPosition | undefined;
  for (let guard = 0; guard < 200; guard += 1) {
    const page = await store.listEvents("testnet", VAULT, {
      ...filter,
      limit,
      ...(before ? { before } : {}),
    });
    if (page.length === 0) break;
    pages.push(page.map((event) => event.id));
    const last = page[page.length - 1]!;
    before = { ledgerSequence: last.ledgerSequence, id: last.id };
  }
  return pages;
}

describe("createUpstashEventIndexStore", () => {
  it("posts JSON command arrays with bearer auth to the trimmed URL and reports insert results", async () => {
    const { fetchImpl, requests, state } = createFakeUpstash();
    const store = upstashStore(fetchImpl);
    const [deposit, paused] = [RECORDED_EVENTS[0]!, RECORDED_EVENTS[3]!];

    expect(await store.putEvent("testnet", VAULT, deposit!)).toBe(true);
    expect(await store.putEvent("testnet", VAULT, deposit!)).toBe(false);
    expect(await store.putEvent("testnet", VAULT, paused!)).toBe(true);

    expect(requests[0]).toEqual({
      url: UPSTASH_URL,
      headers: {
        Authorization: `Bearer ${UPSTASH_TOKEN}`,
        "Content-Type": "application/json",
      },
      args: [
        "ZADD",
        vaultEventsKey("testnet", VAULT),
        "NX",
        1001,
        expect.any(String),
      ],
    });
    // The deposit has a caller so it also writes the account index; the
    // paused event has none and writes only the vault set.
    expect(requests[1]?.args).toEqual([
      "ZADD",
      expect.stringContaining(":account:"),
      "NX",
      1001,
      deposit!.id,
    ]);
    expect(requests.map((r) => r.args[0])).toEqual([
      "ZADD",
      "ZADD",
      "ZADD",
      "ZADD",
      "ZADD",
    ]);
    expect(state.zsets.get(vaultEventsKey("testnet", VAULT))?.size).toBe(2);
  });

  it("returns events in newest-first order with exact ids and counts", async () => {
    const { fetchImpl } = createFakeUpstash();
    const store = upstashStore(fetchImpl);
    const events = pagingFixture();
    await seedStore(store, events);

    const all = await store.listEvents("testnet", VAULT);
    expect(all).toHaveLength(61);
    expect(all.map((event) => event.id)).toEqual(newestFirstIds(events));
  });

  it.each([1, 2, 3, 5, 7, 50])(
    "pages unfiltered results across ledger ties with page size %i and matches the unbounded read",
    async (limit) => {
      const { fetchImpl } = createFakeUpstash();
      const store = upstashStore(fetchImpl);
      const events = pagingFixture();
      await seedStore(store, events);

      const expected = newestFirstIds(events);
      const unbounded = await store.listEvents("testnet", VAULT);
      expect(unbounded.map((event) => event.id)).toEqual(expected);

      const pages = await walkPages(store, limit);
      expect(pages.flat()).toEqual(expected);
      expect(pages.every((page) => page.length <= limit)).toBe(true);
      expect(pages.slice(0, -1).every((page) => page.length === limit)).toBe(
        true
      );
    }
  );

  it.each([1, 2, 3, 5, 7])(
    "pages account-filtered results across ties with page size %i",
    async (limit) => {
      const { fetchImpl } = createFakeUpstash();
      const store = upstashStore(fetchImpl);
      const events = pagingFixture();
      await seedStore(store, events);

      for (const account of [ALICE, BOB]) {
        const expected = newestFirstIds(
          events.filter(
            (event) => "caller" in event && event.caller === account
          )
        );
        const pages = await walkPages(store, limit, { account });
        expect(pages.flat()).toEqual(expected);
        expect(pages.every((page) => page.length <= limit)).toBe(true);
      }
      const alice = await store.listEvents("testnet", VAULT, {
        account: ALICE,
      });
      expect(alice).toHaveLength(21);
    }
  );

  it("filters by type while paging and in unbounded reads", async () => {
    const { fetchImpl } = createFakeUpstash();
    const store = upstashStore(fetchImpl);
    const events = pagingFixture();
    await seedStore(store, events);

    const withdrawals = newestFirstIds(
      events.filter((event) => event.type === "withdraw")
    );
    expect(withdrawals).toHaveLength(30);

    const unbounded = await store.listEvents("testnet", VAULT, {
      type: "withdraw",
    });
    expect(unbounded.map((event) => event.id)).toEqual(withdrawals);

    const pages = await walkPages(store, 4, { type: "withdraw" });
    expect(pages.flat()).toEqual(withdrawals);
  });

  it("returns only events strictly older than a before cursor, including a tied position", async () => {
    const { fetchImpl } = createFakeUpstash();
    const store = upstashStore(fetchImpl);
    const events = pagingFixture();
    await seedStore(store, events);

    const expected = newestFirstIds(events);
    // Index 2 shares its ledger with index 1, so the cursor sits inside a tie.
    const cursorEvent = events.find((event) => event.id === expected[2])!;
    const cursor = {
      ledgerSequence: cursorEvent.ledgerSequence,
      id: cursorEvent.id,
    };

    const older = await store.listEvents("testnet", VAULT, { before: cursor });
    expect(older.map((event) => event.id)).toEqual(expected.slice(3));

    const limited = await store.listEvents("testnet", VAULT, {
      before: cursor,
      limit: 4,
    });
    expect(limited.map((event) => event.id)).toEqual(expected.slice(3, 7));

    const aliceOnly = newestFirstIds(
      events.filter(
        (event) =>
          "caller" in event &&
          event.caller === ALICE &&
          (event.ledgerSequence < cursor.ledgerSequence ||
            (event.ledgerSequence === cursor.ledgerSequence &&
              event.id < cursor.id))
      )
    );
    const aliceBefore = await store.listEvents("testnet", VAULT, {
      account: ALICE,
      before: cursor,
    });
    expect(aliceBefore.map((event) => event.id)).toEqual(aliceOnly);
  });

  it("returns an empty list without calling Redis for a limit below one", async () => {
    const { fetchImpl, requests } = createFakeUpstash();
    const store = upstashStore(fetchImpl);

    expect(await store.listEvents("testnet", VAULT, { limit: 0 })).toEqual([]);
    expect(await store.listEvents("testnet", VAULT, { limit: -3 })).toEqual([]);
    expect(requests).toHaveLength(0);
  });

  it("returns an empty list for an empty vault", async () => {
    const { fetchImpl, requests } = createFakeUpstash();
    const store = upstashStore(fetchImpl);

    expect(await store.listEvents("testnet", VAULT)).toEqual([]);
    expect(requests.map((r) => r.args[0])).toEqual(["ZREVRANGEBYSCORE"]);
  });

  it("returns an empty list when the account index is not an array", async () => {
    const { fetchImpl, requests } = createFakeUpstash((args) =>
      args[0] === "ZREVRANGE" ? { result: "OK" } : undefined
    );
    const store = upstashStore(fetchImpl);

    expect(
      await store.listEvents("testnet", VAULT, { account: ALICE, limit: 5 })
    ).toEqual([]);
    expect(requests.map((r) => r.args[0])).toEqual(["ZREVRANGE"]);
  });

  it("returns an empty list for an account with no indexed events", async () => {
    const { fetchImpl, requests } = createFakeUpstash();
    const store = upstashStore(fetchImpl);
    await seedStore(store, pagingFixture());

    expect(
      await store.listEvents("testnet", VAULT, { account: UNINDEXED_ACCOUNT })
    ).toEqual([]);
    expect(requests[requests.length - 1]?.args[0]).toBe("ZREVRANGE");
    expect(requests.some((r) => r.args[0] === "ZREVRANGEBYSCORE")).toBe(false);
  });

  it("stops paging when Redis returns a non-array result", async () => {
    const { fetchImpl } = createFakeUpstash((args) =>
      args[0] === "ZREVRANGEBYSCORE" ? { result: null } : undefined
    );
    const store = upstashStore(fetchImpl);

    expect(await store.listEvents("testnet", VAULT, { limit: 3 })).toEqual([]);
    expect(await store.listEvents("testnet", VAULT)).toEqual([]);
  });

  it("skips members that do not decode and tolerates a non-numeric score", async () => {
    let patched = false;
    const { fetchImpl, state } = createFakeUpstash((args, run) => {
      if (args[0] !== "ZREVRANGEBYSCORE" || patched) return undefined;
      patched = true;
      const result = run() as string[];
      // The highest-ledger member is never the lowest score, so ignoring its
      // score for the early-exit check does not change the page.
      result[1] = "nan";
      return { result };
    });
    const store = upstashStore(fetchImpl);
    const events = pagingFixture();
    await seedStore(store, events);

    const vKey = vaultEventsKey("testnet", VAULT);
    state.zsets.get(vKey)!.set("not-json", 1);
    state.zsets.get(vKey)!.set('{"id":"partial"}', 2);

    const expected = newestFirstIds(events);
    const page = await store.listEvents("testnet", VAULT, { limit: 5 });
    expect(page.map((event) => event.id)).toEqual(expected.slice(0, 5));

    const all = await store.listEvents("testnet", VAULT);
    expect(all.map((event) => event.id)).toEqual(expected);
  });

  it("reads unbounded results across batches of 500 members", async () => {
    const { fetchImpl, requests } = createFakeUpstash();
    const store = upstashStore(fetchImpl);
    const events: IndexedVaultEvent[] = Array.from(
      { length: 501 },
      (_, i): IndexedVaultEvent => ({
        id: `${String(6000 + i).padStart(10, "0")}-${String(i + 1).padStart(10, "0")}`,
        ledgerSequence: 6000 + i,
        transactionHash: `tx-${i}`,
        type: "paused",
        paused: i % 2 === 0,
      })
    );
    await seedStore(store, events);

    const all = await store.listEvents("testnet", VAULT);
    expect(all.map((event) => event.id)).toEqual(newestFirstIds(events));

    const batches = requests
      .filter((r) => r.args[0] === "ZREVRANGEBYSCORE")
      .map((r) => r.args.slice(-2));
    expect(batches).toEqual([
      [0, 500],
      [500, 500],
    ]);
  });

  it("throws the HTTP status for a non-ok response", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("unavailable", { status: 503 })
    ) as unknown as typeof fetch;
    const store = upstashStore(fetchImpl);

    await expect(store.getCursor("testnet", VAULT)).rejects.toThrow(
      "Upstash Redis request failed with HTTP 503"
    );
  });

  it("throws the Redis error carried in a successful response body", async () => {
    const { fetchImpl } = createFakeUpstash(() => ({ error: "WRONGTYPE" }));
    const store = upstashStore(fetchImpl);

    await expect(
      store.setCursor("testnet", VAULT, { ledger: 9 })
    ).rejects.toThrow("Upstash Redis error: WRONGTYPE");
  });

  it("propagates network failures", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const store = upstashStore(fetchImpl);

    await expect(store.getCursor("testnet", VAULT)).rejects.toThrow(
      "fetch failed"
    );
  });

  it("rejects with the deadline error when a request hangs past the timeout", async () => {
    const fetchImpl = vi.fn(
      () => new Promise<Response>(() => undefined)
    ) as unknown as typeof fetch;
    const store = upstashStore(fetchImpl, 10);

    await expect(store.getCursor("testnet", VAULT)).rejects.toMatchObject({
      code: "UPSTREAM_DEADLINE_EXCEEDED",
    });
  });

  it("uses the global fetch and the default timeout when no fetchImpl is given", async () => {
    const { fetchImpl, requests } = createFakeUpstash();
    vi.stubGlobal("fetch", fetchImpl);
    try {
      const store = createUpstashEventIndexStore({
        url: UPSTASH_URL,
        token: UPSTASH_TOKEN,
      });
      expect(await store.getCursor("testnet", VAULT)).toBeNull();
      expect(requests[0]?.url).toBe(UPSTASH_URL);
      expect(requests[0]?.args).toEqual([
        "GET",
        eventIndexCursorKey("testnet", VAULT),
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("round trips the cursor through GET and SET", async () => {
    const { fetchImpl, requests } = createFakeUpstash();
    const store = upstashStore(fetchImpl);

    expect(await store.getCursor("testnet", VAULT)).toBeNull();
    await store.setCursor("testnet", VAULT, {
      ledger: 4321,
      rpcCursor: "rpc-page-2",
    });
    expect(await store.getCursor("testnet", VAULT)).toEqual({
      ledger: 4321,
      rpcCursor: "rpc-page-2",
    });
    expect(requests[1]?.args).toEqual([
      "SET",
      eventIndexCursorKey("testnet", VAULT),
      JSON.stringify({ ledger: 4321, rpcCursor: "rpc-page-2" }),
    ]);
  });
});

describe("loadEventIndexStore", () => {
  it("selects the Upstash store from the KV alias variables with trimmed credentials", async () => {
    const { fetchImpl, requests } = createFakeUpstash();
    const logger = makeLogger();
    const store = loadEventIndexStore(
      {
        UPSTASH_REDIS_REST_KV_REST_API_URL: `${UPSTASH_URL}/`,
        UPSTASH_REDIS_REST_KV_REST_API_TOKEN: " test-token ",
      },
      { logger, fetchImpl, timeoutMs: 1_000 }
    );

    await store.setCursor("testnet", VAULT, { ledger: 77 });
    expect(requests[0]?.url).toBe(UPSTASH_URL);
    expect(requests[0]?.headers.Authorization).toBe("Bearer test-token");
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("falls back to the in-memory store with a warning under Vercel", async () => {
    const { fetchImpl, requests } = createFakeUpstash();
    const logger = makeLogger();
    const store = loadEventIndexStore(
      { VERCEL_ENV: "production", UPSTASH_REDIS_REST_URL: UPSTASH_URL },
      { logger, fetchImpl }
    );

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("no shared event index store configured"),
      { store: "in-memory", env: "production" }
    );
    expect(await store.getCursor("testnet", VAULT)).toBeNull();
    expect(requests).toHaveLength(0);
  });

  it("falls back to the in-memory store with an info log outside Vercel", () => {
    const logger = makeLogger();
    loadEventIndexStore({ UPSTASH_REDIS_REST_URL: UPSTASH_URL }, { logger });

    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining("no shared event index store configured"),
      { store: "in-memory" }
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
