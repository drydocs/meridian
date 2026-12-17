import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createInMemoryVaultEventsStore,
  createUpstashVaultEventsStore,
  loadVaultEventsStore,
} from "./vault-events-store";
import type { VaultEvent } from "./vault-events";

const FIXTURE_EVENTS: VaultEvent[] = [
  {
    id: "evt-001",
    ledgerSequence: 105,
    transactionHash: "0000000000000000000000000000000000000000000000000000000000000105",
    timestamp: new Date("2026-11-18T12:00:00.000Z"),
    type: "deposit",
    caller: "GCALLER",
    amount: "1000",
    adapterSharesCredited: "990",
    sharesMinted: "990",
  },
  {
    id: "evt-002",
    ledgerSequence: 104,
    transactionHash: "0000000000000000000000000000000000000000000000000000000000000104",
    timestamp: new Date("2026-11-18T11:00:00.000Z"),
    type: "withdraw",
    caller: "GCALLER",
    shares: "500",
    usdcOut: "505",
  },
  {
    id: "evt-003",
    ledgerSequence: 103,
    transactionHash: "0000000000000000000000000000000000000000000000000000000000000103",
    timestamp: new Date("2026-11-18T10:00:00.000Z"),
    type: "performance_fee",
    caller: "GCALLER",
    treasury: "GTREASURY",
    fee: "100",
    treasuryShares: "99",
  },
];

describe("createInMemoryVaultEventsStore", () => {
  let store: ReturnType<typeof createInMemoryVaultEventsStore>;

  beforeEach(() => {
    store = createInMemoryVaultEventsStore();
  });

  it("append and getEventsNewerThan returns events newest first", async () => {
    await store.append("testnet", "CVAULT", FIXTURE_EVENTS);
    const events = await store.getEventsNewerThan("testnet", "CVAULT", -1, 10);
    expect(events).toHaveLength(3);
    expect(events[0].ledgerSequence).toBe(105);
    expect(events[1].ledgerSequence).toBe(104);
    expect(events[2].ledgerSequence).toBe(103);
  });

  it("fromLedger filters events with ledger > fromLedger", async () => {
    await store.append("testnet", "CVAULT", FIXTURE_EVENTS);
    const events = await store.getEventsNewerThan("testnet", "CVAULT", 103, 10);
    expect(events).toHaveLength(2);
    expect(events[0].ledgerSequence).toBe(105);
    expect(events[1].ledgerSequence).toBe(104);
  });

  it("fromLedger with value equal to highest event returns empty", async () => {
    await store.append("testnet", "CVAULT", FIXTURE_EVENTS);
    const events = await store.getEventsNewerThan("testnet", "CVAULT", 105, 10);
    expect(events).toHaveLength(0);
  });

  it("limit parameter limits the number of events", async () => {
    await store.append("testnet", "CVAULT", FIXTURE_EVENTS);
    const events = await store.getEventsNewerThan("testnet", "CVAULT", -1, 2);
    expect(events).toHaveLength(2);
    expect(events[0].ledgerSequence).toBe(105);
    expect(events[1].ledgerSequence).toBe(104);
  });

  it("getHighestLedger returns the highest ledger", async () => {
    await store.append("testnet", "CVAULT", FIXTURE_EVENTS);
    const highest = await store.getHighestLedger("testnet", "CVAULT");
    expect(highest).toBe(105);
  });

  it("getHighestLedger returns null for empty store", async () => {
    const highest = await store.getHighestLedger("testnet", "CVAULT");
    expect(highest).toBeNull();
  });

  it("multiple appends accumulate events", async () => {
    await store.append("testnet", "CVAULT", FIXTURE_EVENTS.slice(0, 2));
    await store.append("testnet", "CVAULT", FIXTURE_EVENTS.slice(2));
    const events = await store.getEventsNewerThan("testnet", "CVAULT", -1, 10);
    expect(events).toHaveLength(3);
  });

  it("different vaults have separate event series", async () => {
    await store.append("testnet", "CVAULT1", FIXTURE_EVENTS);
    await store.append("testnet", "CVAULT2", FIXTURE_EVENTS.slice(0, 1));
    const events1 = await store.getEventsNewerThan("testnet", "CVAULT1", -1, 10);
    const events2 = await store.getEventsNewerThan("testnet", "CVAULT2", -1, 10);
    expect(events1).toHaveLength(3);
    expect(events2).toHaveLength(1);
  });

  it("different networks have separate event series", async () => {
    await store.append("testnet", "CVAULT", FIXTURE_EVENTS);
    await store.append("mainnet", "CVAULT", FIXTURE_EVENTS.slice(0, 1));
    const eventsTestnet = await store.getEventsNewerThan("testnet", "CVAULT", -1, 10);
    const eventsMainnet = await store.getEventsNewerThan("mainnet", "CVAULT", -1, 10);
    expect(eventsTestnet).toHaveLength(3);
    expect(eventsMainnet).toHaveLength(1);
  });
});

describe("loadVaultEventsStore", () => {
  it("returns in-memory store when no Upstash credentials", () => {
    const store = loadVaultEventsStore({}, {
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    expect(store).toBeDefined();
    expect(typeof store.append).toBe("function");
    expect(typeof store.getEventsNewerThan).toBe("function");
    expect(typeof store.getHighestLedger).toBe("function");
  });

  it("warns in Vercel environment when no credentials", () => {
    const warn = vi.fn();
    const store = loadVaultEventsStore(
      { VERCEL_ENV: "production" },
      { logger: { info: vi.fn(), warn, error: vi.fn() } }
    );
    expect(warn).toHaveBeenCalledWith(
      "[vault-events-store] no shared events store configured; events will not persist across invocations",
      { store: "in-memory", env: "production" }
    );
  });

  it("logs info in local environment when no credentials", () => {
    const info = vi.fn();
    const store = loadVaultEventsStore(
      {},
      { logger: { info, warn: vi.fn(), error: vi.fn() } }
    );
    expect(info).toHaveBeenCalledWith(
      "[vault-events-store] no shared events store configured; events will not persist across invocations",
      { store: "in-memory" }
    );
  });
});