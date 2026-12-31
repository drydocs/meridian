import { describe, it, expect } from "vitest";
import { APP_NETWORK } from "@meridian/shared";
import {
  createInMemoryEventIndexStore,
  type IndexedVaultEvent,
} from "@meridian/stellar-sdk-helpers";
import { handleGetVaultEvents } from "./vault-events";
import { handleGetKeeperHealth } from "./admin";
import { resolveCoordinatorVault } from "./coordinator-vault";

const VAULT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const ALICE = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const BOB = "GBDEVU63Y6NTHJQQZIKVTC23NWLQVP3WJ2RI2OTSJTNYOIGICST6DUXR";

const EVENTS: IndexedVaultEvent[] = [
  {
    id: "0000002001-0000000001",
    ledgerSequence: 2001,
    transactionHash: "tx-1",
    type: "deposit",
    caller: ALICE,
    amount: "1000",
    adapterSharesCredited: "1000",
    sharesMinted: "1000",
  },
  {
    id: "0000002002-0000000001",
    ledgerSequence: 2002,
    transactionHash: "tx-2",
    type: "deposit",
    caller: BOB,
    amount: "2000",
    adapterSharesCredited: "2000",
    sharesMinted: "2000",
  },
  {
    id: "0000002003-0000000001",
    ledgerSequence: 2003,
    transactionHash: "tx-3",
    type: "withdraw",
    caller: ALICE,
    shares: "500",
    usdcOut: "500",
  },
  {
    id: "0000002004-0000000001",
    ledgerSequence: 2004,
    transactionHash: "tx-4",
    type: "paused",
    paused: true,
  },
];

describe("handleGetVaultEvents", () => {
  it("filters by account and by type and paginates newest-first with a cursor", async () => {
    const store = createInMemoryEventIndexStore();
    for (const event of EVENTS) {
      await store.putEvent(APP_NETWORK.network, VAULT, event);
    }

    // Full list paginated 2 at a time (newest first).
    const page1 = await handleGetVaultEvents(
      { vault: VAULT, limit: "2" },
      { store }
    );
    expect(page1.status).toBe(200);
    const body1 = page1.body as {
      events: IndexedVaultEvent[];
      nextCursor: string | null;
      truncated: boolean;
    };
    expect(body1.events.map((e) => e.id)).toEqual([
      "0000002004-0000000001",
      "0000002003-0000000001",
    ]);
    expect(body1.truncated).toBe(true);
    expect(body1.nextCursor).toBeTruthy();

    const page2 = await handleGetVaultEvents(
      { vault: VAULT, limit: "2", cursor: body1.nextCursor! },
      { store }
    );
    expect(page2.status).toBe(200);
    const body2 = page2.body as {
      events: IndexedVaultEvent[];
      nextCursor: string | null;
      truncated: boolean;
    };
    expect(body2.events.map((e) => e.id)).toEqual([
      "0000002002-0000000001",
      "0000002001-0000000001",
    ]);
    expect(body2.truncated).toBe(false);
    expect(body2.nextCursor).toBeNull();

    // Filter by account.
    const byAccount = await handleGetVaultEvents(
      { vault: VAULT, account: ALICE },
      { store }
    );
    expect(byAccount.status).toBe(200);
    expect(
      (byAccount.body as { events: IndexedVaultEvent[] }).events.map(
        (e) => e.id
      )
    ).toEqual(["0000002003-0000000001", "0000002001-0000000001"]);

    // Filter by type.
    const byType = await handleGetVaultEvents(
      { vault: VAULT, type: "deposit" },
      { store }
    );
    expect(byType.status).toBe(200);
    expect(
      (byType.body as { events: IndexedVaultEvent[] }).events.map((e) => e.id)
    ).toEqual(["0000002002-0000000001", "0000002001-0000000001"]);

    // Filter by both account and type.
    const byBoth = await handleGetVaultEvents(
      { vault: VAULT, account: ALICE, type: "deposit" },
      { store }
    );
    expect(byBoth.status).toBe(200);
    expect(
      (byBoth.body as { events: IndexedVaultEvent[] }).events.map((e) => e.id)
    ).toEqual(["0000002001-0000000001"]);
  });

  it("rejects missing vault, invalid account, invalid type, and invalid cursor", async () => {
    const store = createInMemoryEventIndexStore();
    expect((await handleGetVaultEvents({}, { store })).status).toBe(400);
    expect(
      (await handleGetVaultEvents({ vault: VAULT, account: "bad" }, { store }))
        .status
    ).toBe(400);
    expect(
      (
        await handleGetVaultEvents(
          { vault: VAULT, type: "transfer" },
          { store }
        )
      ).status
    ).toBe(400);
    expect(
      (await handleGetVaultEvents({ vault: VAULT, cursor: "bad" }, { store }))
        .status
    ).toBe(400);
  });

  it("returns 404 for a vault that is neither a contract id nor a known pool", async () => {
    const store = createInMemoryEventIndexStore();
    const res = await handleGetVaultEvents(
      { vault: "not-a-known-pool" },
      { store }
    );
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: "vault not found",
      vault: "not-a-known-pool",
    });
  });

  it("rejects limits outside 1 to 200 and non-integer limits", async () => {
    const store = createInMemoryEventIndexStore();
    for (const limit of ["0", "201", "abc", "1.5", "-1"]) {
      const res = await handleGetVaultEvents(
        { vault: VAULT, limit },
        { store }
      );
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        error: "limit must be an integer between 1 and 200",
      });
    }
  });

  it("rejects cursors with a malformed ledger or id part", async () => {
    const store = createInMemoryEventIndexStore();
    for (const cursor of ["abc:0000002001", "0:id", ":id", "2001:"]) {
      const res = await handleGetVaultEvents(
        { vault: VAULT, cursor },
        { store }
      );
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: "Invalid cursor" });
    }
  });

  it("rejects repeated query parameters that arrive as arrays", async () => {
    const store = createInMemoryEventIndexStore();
    const cursorRes = await handleGetVaultEvents(
      { vault: VAULT, cursor: ["2001:a", "2002:b"] },
      { store }
    );
    expect(cursorRes.status).toBe(400);
    expect(cursorRes.body).toEqual({ error: "Invalid cursor" });

    const typeRes = await handleGetVaultEvents(
      { vault: VAULT, type: ["deposit", "withdraw"] },
      { store }
    );
    expect(typeRes.status).toBe(400);
    expect(typeRes.body).toEqual({ error: "Invalid event type" });

    const accountRes = await handleGetVaultEvents(
      { vault: VAULT, account: [ALICE, BOB] },
      { store }
    );
    expect(accountRes.status).toBe(400);
    expect(accountRes.body).toEqual({ error: "Invalid account address" });
  });

  it("returns 503 when the event store read fails", async () => {
    const failingStore = {
      ...createInMemoryEventIndexStore(),
      listEvents: async () => {
        throw new Error("store unavailable");
      },
    };
    const res = await handleGetVaultEvents(
      { vault: VAULT },
      { store: failingStore }
    );
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ error: "Failed to read vault events" });
  });

  it("returns no nextCursor on the last page and a cursor only when more events exist", async () => {
    const store = createInMemoryEventIndexStore();
    for (const event of EVENTS) {
      await store.putEvent(APP_NETWORK.network, VAULT, event);
    }

    // Exactly limit events remain: nothing is truncated, so no cursor.
    const exact = await handleGetVaultEvents(
      { vault: VAULT, limit: "4" },
      { store }
    );
    expect(exact.status).toBe(200);
    expect(exact.body).toMatchObject({
      vault: VAULT,
      truncated: false,
      nextCursor: null,
    });
    expect((exact.body as { events: unknown[] }).events).toHaveLength(4);

    // One more event than the limit: truncated, cursor points at the last returned event.
    const short = await handleGetVaultEvents(
      { vault: VAULT, limit: "3" },
      { store }
    );
    expect(short.body).toMatchObject({
      truncated: true,
      nextCursor: "2002:0000002002-0000000001",
    });
    expect(
      (short.body as { events: IndexedVaultEvent[] }).events.map((e) => e.id)
    ).toEqual([
      "0000002004-0000000001",
      "0000002003-0000000001",
      "0000002002-0000000001",
    ]);
  });
});

describe("handleGetKeeperHealth eventIndex", () => {
  it("reports cursor ledger and lag, and marks index unhealthy when lag exceeds 720 ledgers", async () => {
    const vault = resolveCoordinatorVault();
    if (!vault) return;

    const store = createInMemoryEventIndexStore();
    await store.setCursor(APP_NETWORK.network, vault.contractId, {
      ledger: 5000,
    });

    const healthyRes = await handleGetKeeperHealth({
      eventIndexStore: store,
      getLedgerWindow: async () => ({ oldestLedger: 4000, latestLedger: 5720 }),
    });
    expect(healthyRes.status).toBe(200);
    const healthyBody = healthyRes.body as {
      eventIndex: {
        cursorLedger: number | null;
        lagLedgers: number | null;
        healthy: boolean;
      };
    };
    expect(healthyBody.eventIndex.cursorLedger).toBe(5000);
    expect(healthyBody.eventIndex.lagLedgers).toBe(720);
    expect(healthyBody.eventIndex.healthy).toBe(true);

    const staleRes = await handleGetKeeperHealth({
      eventIndexStore: store,
      getLedgerWindow: async () => ({ oldestLedger: 4000, latestLedger: 5721 }),
    });
    const staleBody = staleRes.body as {
      eventIndex: {
        cursorLedger: number | null;
        lagLedgers: number | null;
        healthy: boolean;
      };
    };
    expect(staleBody.eventIndex.cursorLedger).toBe(5000);
    expect(staleBody.eventIndex.lagLedgers).toBe(721);
    expect(staleBody.eventIndex.healthy).toBe(false);
  });

  it("reports the index as unhealthy with no lag when no cursor has been stored", async () => {
    const vault = resolveCoordinatorVault();
    if (!vault) return;

    const store = createInMemoryEventIndexStore();
    const res = await handleGetKeeperHealth({
      eventIndexStore: store,
      getLedgerWindow: async () => ({ oldestLedger: 4000, latestLedger: 5000 }),
    });
    expect(res.status).toBe(200);
    const body = res.body as {
      eventIndex: {
        cursorLedger: number | null;
        latestLedger: number | null;
        lagLedgers: number | null;
        healthy: boolean;
      };
    };
    expect(body.eventIndex.cursorLedger).toBeNull();
    expect(body.eventIndex.latestLedger).toBe(5000);
    expect(body.eventIndex.lagLedgers).toBeNull();
    expect(body.eventIndex.healthy).toBe(false);
  });

  it("reports the index as unhealthy when the cursor read fails", async () => {
    const vault = resolveCoordinatorVault();
    if (!vault) return;

    const store = createInMemoryEventIndexStore();
    await store.setCursor(APP_NETWORK.network, vault.contractId, {
      ledger: 5000,
    });
    const failingStore = {
      ...store,
      getCursor: async () => {
        throw new Error("cursor unavailable");
      },
    };
    const res = await handleGetKeeperHealth({
      eventIndexStore: failingStore,
      getLedgerWindow: async () => ({ oldestLedger: 4000, latestLedger: 5000 }),
    });
    expect(res.status).toBe(200);
    const body = res.body as {
      eventIndex: {
        cursorLedger: number | null;
        lagLedgers: number | null;
        healthy: boolean;
      };
    };
    expect(body.eventIndex.cursorLedger).toBeNull();
    expect(body.eventIndex.lagLedgers).toBeNull();
    expect(body.eventIndex.healthy).toBe(false);
  });

  it("reports the index as unhealthy when the ledger window read fails", async () => {
    const vault = resolveCoordinatorVault();
    if (!vault) return;

    const store = createInMemoryEventIndexStore();
    await store.setCursor(APP_NETWORK.network, vault.contractId, {
      ledger: 5000,
    });
    const res = await handleGetKeeperHealth({
      eventIndexStore: store,
      getLedgerWindow: async () => {
        throw new Error("rpc unavailable");
      },
    });
    expect(res.status).toBe(200);
    const body = res.body as {
      eventIndex: {
        cursorLedger: number | null;
        latestLedger: number | null;
        lagLedgers: number | null;
        healthy: boolean;
      };
    };
    expect(body.eventIndex.cursorLedger).toBe(5000);
    expect(body.eventIndex.latestLedger).toBeNull();
    expect(body.eventIndex.lagLedgers).toBeNull();
    expect(body.eventIndex.healthy).toBe(false);
  });
});

describe("handleGetVaultEvents fromLedger", () => {
  it("returns only later ledgers and combines with filters and the cursor", async () => {
    const store = createInMemoryEventIndexStore();
    for (const event of EVENTS) {
      await store.putEvent(APP_NETWORK.network, VAULT, event);
    }
    const ids = async (query: Record<string, string>) => {
      const result = await handleGetVaultEvents(
        { vault: VAULT, fromLedger: "2001", ...query },
        { store }
      );
      expect(result.status).toBe(200);
      const body = result.body as {
        events: IndexedVaultEvent[];
        nextCursor: string | null;
      };
      return {
        ids: body.events.map((e) => e.ledgerSequence),
        nextCursor: body.nextCursor,
      };
    };

    const first = await ids({ limit: "2" });
    expect(first.ids).toEqual([2004, 2003]);
    const second = await ids({ limit: "2", cursor: first.nextCursor! });
    expect(second).toEqual({ ids: [2002], nextCursor: null });
    expect((await ids({ account: ALICE })).ids).toEqual([2003]);
    expect((await ids({ type: "deposit" })).ids).toEqual([2002]);
  });

  it.each(["0", "-1", "1.5", "abc", ""])("rejects %j", async (fromLedger) => {
    const result = await handleGetVaultEvents({ vault: VAULT, fromLedger });
    expect(result.status).toBe(400);
  });
});
