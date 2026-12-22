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
});
