import { describe, it, expect, vi } from "vitest";
import {
  createInMemoryEventIndexStore,
  evaluateEventIndexHealth,
  EVENT_INDEX_MAX_HEALTHY_LAG_LEDGERS,
  parseEventIndexStartLedger,
  reconcileVaultEvents,
  runEventIndexer,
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
