import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  decodeScVal,
  summarizeAction,
  getAdminActionHistory,
  getAdminActionHistoryPage,
  InvalidAdminHistoryCursorError,
  getRpcAdminHistory,
} from "./admin-history";
import { Address, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import type { StellarNetwork } from "./types";

const network: StellarNetwork = {
  network: "testnet",
  rpcUrl: "https://soroban-testnet.stellar.org",
  passphrase: "Test SDF Network ; September 2015",
};

const VAULT_ID = "CBOE7JPROCMUKQ4NJWPKCLBBQGHLTGV4X3463DHK4D7KX6KWXGZETAJL";
const VAULT_ADDRESS_B64 =
  "AAAAEgAAAAFcT6XxcJlFQ41NnqEsIYGOuZq8vvntjOrg/qv5VrmySQ==";
const OTHER_CONTRACT_B64 =
  "AAAAEgAAAAHXkotywnA8z+r365/0701QSlWouXn8m0UOoshCtNHOYQ==";
const SET_PAUSED_SYM_B64 = "AAAADwAAAApzZXRfcGF1c2VkAAA=";
const DEPOSIT_SYM_B64 = "AAAADwAAAAdkZXBvc2l0AA==";
const CALLER_ADDRESS_B64 =
  "AAAAEgAAAAAAAAAAQj59BfLsr7/sGSshWj8b6WrtuNjnAlSr40E+AgfeVrI=";
const BOOL_TRUE_B64 = "AAAAAAAAAAE=";

function operationsPage(
  records: Array<{
    id: string;
    transaction_hash: string;
    created_at: string;
    source_account: string;
    parameters?: Array<{ type: string; value: string }>;
  }>,
  nextHref?: string
) {
  return {
    ok: true,
    json: async () => ({
      _embedded: { records },
      _links: nextHref ? { next: { href: nextHref } } : {},
    }),
  };
}

describe("decodeScVal", () => {
  it("decodes a contract address from base64", () => {
    const result = decodeScVal(
      "AAAAEgAAAAEJIX5C6S3X6ftDOw+T3MtGCdZN6Xv2zEfpPmTF42f8og=="
    );
    expect(result).not.toBeNull();
    expect(result?.switchName).toBe("scvAddress");
    expect(result?.value).toBe(
      "CAESC7SC5EW5P2P3IM5Q7E64ZNDATVSN5F57NTCH5E7GJRPDM76KF7QM"
    );
  });

  it("decodes a symbol from base64", () => {
    const result = decodeScVal("AAAADwAAAARwdXNo");
    expect(result).not.toBeNull();
    expect(result?.switchName).toBe("scvSymbol");
    expect(result?.value).toBe("push");
  });

  it("decodes a u64 from base64", () => {
    const result = decodeScVal("AAAABQAAAAAB4386");
    expect(result).not.toBeNull();
    expect(result?.switchName).toBe("scvU64");
    expect(result?.value).toBe("31686458");
  });

  it("decodes an i128 from base64", () => {
    const base64 = nativeToScVal(50_000_000n, { type: "i128" }).toXDR("base64");
    const result = decodeScVal(base64);
    expect(result?.switchName).toBe("scvI128");
    expect(result?.value).toBe("50000000");
  });

  it("returns null for invalid base64", () => {
    expect(decodeScVal("not-valid-base64!!!")).toBeNull();
  });
});

describe("summarizeAction", () => {
  it("summarizes set_paused with true", () => {
    expect(
      summarizeAction("set_paused", [
        { type: "Address", value: "C..." },
        { type: "Sym", value: "set_paused" },
        { type: "Bool", value: true },
      ])
    ).toBe("Vault deposits paused");
  });

  it("summarizes set_paused with false", () => {
    expect(
      summarizeAction("set_paused", [
        { type: "Address", value: "C..." },
        { type: "Sym", value: "set_paused" },
        { type: "Bool", value: false },
      ])
    ).toBe("Vault deposits unpaused");
  });

  it("summarizes set_admin with an address", () => {
    expect(
      summarizeAction("set_admin", [
        { type: "Address", value: "C..." },
        { type: "Sym", value: "set_admin" },
        {
          type: "Address",
          value: "GNEWADMIN234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDE",
        },
      ])
    ).toBe("New admin set to GNEWADMI...BCDE");
  });

  it("falls back to a generic message when set_admin's address param is missing", () => {
    expect(
      summarizeAction("set_admin", [
        { type: "Address", value: "C..." },
        { type: "Sym", value: "set_admin" },
      ])
    ).toBe("Admin address changed");
  });

  it("falls back to a generic message when set_paused's bool param is missing", () => {
    expect(
      summarizeAction("set_paused", [
        { type: "Address", value: "C..." },
        { type: "Sym", value: "set_paused" },
      ])
    ).toBe("Pause state toggled");
  });

  it("summarizes set_adapter with an address", () => {
    expect(
      summarizeAction("set_adapter", [
        { type: "Address", value: "C..." },
        { type: "Sym", value: "set_adapter" },
        {
          type: "Address",
          value: "CNEWADAPTER34567890ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCD",
        },
      ])
    ).toBe("Adapter switched to CNEWADAP...ABCD");
  });

  it("falls back to a generic message when set_adapter's address param is missing", () => {
    expect(
      summarizeAction("set_adapter", [
        { type: "Address", value: "C..." },
        { type: "Sym", value: "set_adapter" },
      ])
    ).toBe("Adapter updated");
  });

  it("summarizes migrate_adapter", () => {
    expect(
      summarizeAction("migrate_adapter", [
        { type: "Address", value: "C..." },
        { type: "Sym", value: "migrate_adapter" },
        {
          type: "Address",
          value: "CNEWADAPTER34567890ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCD",
        },
      ])
    ).toBe("Migrated adapter to CNEWADAP...ABCD");
  });

  it("falls back to a generic message when migrate_adapter's address param is missing", () => {
    expect(
      summarizeAction("migrate_adapter", [
        { type: "Address", value: "C..." },
        { type: "Sym", value: "migrate_adapter" },
      ])
    ).toBe("Adapter migrated");
  });

  it("summarizes begin_migration with the target adapter address", () => {
    expect(
      summarizeAction("begin_migration", [
        { type: "Address", value: "C..." },
        { type: "Sym", value: "begin_migration" },
        {
          type: "Address",
          value: "CNEWADAPTER34567890ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCD",
        },
      ])
    ).toBe("Migration cooldown started for CNEWADAP...ABCD");
  });

  it("falls back to a generic message when begin_migration's address param is missing", () => {
    expect(
      summarizeAction("begin_migration", [
        { type: "Address", value: "C..." },
        { type: "Sym", value: "begin_migration" },
      ])
    ).toBe("Migration cooldown started");
  });

  it("summarizes transfer_admin with a nominee address", () => {
    expect(
      summarizeAction("transfer_admin", [
        { type: "Address", value: "C..." },
        { type: "Sym", value: "transfer_admin" },
        {
          type: "Address",
          value: "GNOMINEE234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEF",
        },
      ])
    ).toBe("Admin transfer nominated GNOMINEE...CDEF");
  });

  it("falls back to a generic message when transfer_admin's nominee param is missing", () => {
    expect(
      summarizeAction("transfer_admin", [
        { type: "Address", value: "C..." },
        { type: "Sym", value: "transfer_admin" },
      ])
    ).toBe("Admin transfer initiated");
  });

  it("summarizes accept_admin without extra params", () => {
    expect(
      summarizeAction("accept_admin", [
        { type: "Address", value: "C..." },
        { type: "Sym", value: "accept_admin" },
      ])
    ).toBe("Admin transfer accepted");
  });
});

describe("getAdminActionHistory", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  it("returns actions matching the vault contract and an admin function", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      operationsPage([
        {
          id: "op1",
          transaction_hash: "HASH1",
          created_at: "2026-08-27T20:00:00Z",
          source_account: "GADMIN",
          parameters: [
            { type: "Address", value: VAULT_ADDRESS_B64 },
            { type: "Sym", value: SET_PAUSED_SYM_B64 },
            { type: "Bool", value: BOOL_TRUE_B64 },
          ],
        },
      ]) as never
    );

    const actions = await getAdminActionHistory(network, VAULT_ID);

    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      id: "op1",
      type: "set_paused",
      transactionHash: "HASH1",
      sourceAccount: "GADMIN",
      summary: "Vault deposits paused",
    });
  });

  it("skips operations against a different contract", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      operationsPage([
        {
          id: "op1",
          transaction_hash: "HASH1",
          created_at: "2026-08-27T20:00:00Z",
          source_account: "GADMIN",
          parameters: [
            { type: "Address", value: OTHER_CONTRACT_B64 },
            { type: "Sym", value: SET_PAUSED_SYM_B64 },
          ],
        },
      ]) as never
    );

    const actions = await getAdminActionHistory(network, VAULT_ID);
    expect(actions).toEqual([]);
  });

  it("skips operations calling a non-admin function on the vault", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      operationsPage([
        {
          id: "op1",
          transaction_hash: "HASH1",
          created_at: "2026-08-27T20:00:00Z",
          source_account: "GUSER",
          parameters: [
            { type: "Address", value: VAULT_ADDRESS_B64 },
            { type: "Sym", value: DEPOSIT_SYM_B64 },
            { type: "Address", value: CALLER_ADDRESS_B64 },
          ],
        },
      ]) as never
    );

    const actions = await getAdminActionHistory(network, VAULT_ID);
    expect(actions).toEqual([]);
  });

  it("skips operations with fewer than two parameters", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      operationsPage([
        {
          id: "op1",
          transaction_hash: "HASH1",
          created_at: "2026-08-27T20:00:00Z",
          source_account: "GADMIN",
          parameters: [{ type: "Address", value: VAULT_ADDRESS_B64 }],
        },
      ]) as never
    );

    const actions = await getAdminActionHistory(network, VAULT_ID);
    expect(actions).toEqual([]);
  });

  it("follows the next cursor across pages until exhausted", async () => {
    const page1 = operationsPage(
      [
        {
          id: "op1",
          transaction_hash: "HASH1",
          created_at: "2026-08-27T20:00:00Z",
          source_account: "GADMIN",
          parameters: [
            { type: "Address", value: VAULT_ADDRESS_B64 },
            { type: "Sym", value: SET_PAUSED_SYM_B64 },
          ],
        },
      ],
      "https://horizon-testnet.stellar.org/operations?cursor=PAGE2"
    );
    const page2 = operationsPage([
      {
        id: "op2",
        transaction_hash: "HASH2",
        created_at: "2026-08-27T20:05:00Z",
        source_account: "GADMIN",
        parameters: [
          { type: "Address", value: VAULT_ADDRESS_B64 },
          { type: "Sym", value: SET_PAUSED_SYM_B64 },
        ],
      },
    ]);
    vi.mocked(fetch)
      .mockResolvedValueOnce(page1 as never)
      .mockResolvedValueOnce(page2 as never);

    const actions = await getAdminActionHistory(network, VAULT_ID);

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(actions.map((a) => a.id)).toEqual(["op1", "op2"]);
  });

  it("bounds every paged request with an AbortSignal", async () => {
    const page1 = operationsPage(
      [
        {
          id: "op1",
          transaction_hash: "HASH1",
          created_at: "2026-08-27T20:00:00Z",
          source_account: "GADMIN",
          parameters: [
            { type: "Address", value: VAULT_ADDRESS_B64 },
            { type: "Sym", value: SET_PAUSED_SYM_B64 },
          ],
        },
      ],
      "https://horizon-testnet.stellar.org/operations?cursor=PAGE2"
    );
    const page2 = operationsPage([]);
    vi.mocked(fetch)
      .mockResolvedValueOnce(page1 as never)
      .mockResolvedValueOnce(page2 as never);

    await getAdminActionHistory(network, VAULT_ID);

    expect(fetch).toHaveBeenCalledTimes(2);
    for (const call of vi.mocked(fetch).mock.calls) {
      expect(call[1]).toMatchObject({ signal: expect.any(AbortSignal) });
    }
  });

  it("fails fast when a Horizon page hangs instead of waiting forever", async () => {
    vi.mocked(fetch).mockImplementationOnce(
      () => new Promise(() => {}) as never
    );

    await expect(
      getAdminActionHistory(network, VAULT_ID, { pageTimeoutMs: 5 })
    ).rejects.toThrow(/Horizon operations timed out after 5ms/);
  });

  it("stops paging once the requested limit is reached", async () => {
    const page1 = operationsPage(
      [
        {
          id: "op1",
          transaction_hash: "HASH1",
          created_at: "2026-08-27T20:00:00Z",
          source_account: "GADMIN",
          parameters: [
            { type: "Address", value: VAULT_ADDRESS_B64 },
            { type: "Sym", value: SET_PAUSED_SYM_B64 },
          ],
        },
      ],
      "https://horizon-testnet.stellar.org/operations?cursor=PAGE2"
    );
    vi.mocked(fetch).mockResolvedValueOnce(page1 as never);

    const actions = await getAdminActionHistory(network, VAULT_ID, {
      limit: 1,
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(actions).toHaveLength(1);
  });

  it("throws when the Horizon request fails", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: false,
      status: 503,
    } as never);

    await expect(getAdminActionHistory(network, VAULT_ID)).rejects.toThrow(
      /Horizon operations request failed: 503/
    );
  });

  it("stops after maxPages when no page yields a match", async () => {
    // Horizon returns network-wide operations, so a quiet vault never fills
    // `limit`; maxPages is the only thing bounding the number of upstream calls.
    vi.mocked(fetch).mockResolvedValue(
      operationsPage(
        [
          {
            id: "op1",
            transaction_hash: "HASH1",
            created_at: "2026-08-27T20:00:00Z",
            source_account: "GUSER",
            parameters: [
              { type: "Address", value: OTHER_CONTRACT_B64 },
              { type: "Sym", value: SET_PAUSED_SYM_B64 },
            ],
          },
        ],
        "https://horizon-testnet.stellar.org/operations?cursor=NEXT"
      ) as never
    );

    const actions = await getAdminActionHistory(network, VAULT_ID, {
      maxPages: 3,
    });

    expect(actions).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("sends an abort signal on every page when scanTimeoutMs is set", async () => {
    vi.mocked(fetch).mockResolvedValue(
      operationsPage(
        [
          {
            id: "op-other",
            transaction_hash: "HASH",
            created_at: "2026-08-27T20:00:00Z",
            source_account: "GADMIN",
          },
        ],
        "https://horizon-testnet.stellar.org/operations?cursor=NEXT"
      ) as never
    );

    await getAdminActionHistory(network, VAULT_ID, {
      maxPages: 2,
      scanTimeoutMs: 5_000,
    });

    const signals = vi
      .mocked(fetch)
      .mock.calls.map(([, init]) => (init as RequestInit).signal);
    expect(signals).toHaveLength(2);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[1]).toBeInstanceOf(AbortSignal);
  });

  it("still bounds each page when scanTimeoutMs is omitted", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(operationsPage([]) as never);

    await getAdminActionHistory(network, VAULT_ID);

    const [, init] = vi.mocked(fetch).mock.calls[0]!;
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it("rejects when the scan exceeds its time budget", async () => {
    vi.mocked(fetch).mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          (init as RequestInit).signal!.addEventListener("abort", () =>
            reject((init as RequestInit).signal!.reason)
          );
        })
    );

    await expect(
      getAdminActionHistory(network, VAULT_ID, { scanTimeoutMs: 20 })
    ).rejects.toMatchObject({ name: "TimeoutError" });
  });
});

describe("getAdminActionHistoryPage cursors", () => {
  const adminRecord = (n: number) => ({
    id: `op${n}`,
    paging_token: `${1000 + n}`,
    transaction_hash: `HASH${n}`,
    created_at: "2026-08-27T20:00:00Z",
    source_account: "GADMIN",
    parameters: [
      { type: "Address", value: VAULT_ADDRESS_B64 },
      { type: "Sym", value: SET_PAUSED_SYM_B64 },
    ],
  });
  const unrelatedRecord = (n: number) => ({
    ...adminRecord(n),
    parameters: [{ type: "Address", value: OTHER_CONTRACT_B64 }],
  });
  const cursorOf = (token: string) =>
    Buffer.from(JSON.stringify({ p: token }), "utf8").toString("base64url");

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  it("returns a cursor at the last examined operation when the limit lands mid-page", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      operationsPage([
        adminRecord(1),
        unrelatedRecord(2),
        adminRecord(3),
        adminRecord(4),
      ]) as never
    );

    const page = await getAdminActionHistoryPage(network, VAULT_ID, {
      limit: 2,
    });

    expect(page.actions.map((a) => a.id)).toEqual(["op1", "op3"]);
    expect(page.nextCursor).toBe(cursorOf("1003"));
  });

  it("continues after the cursor without repeating or skipping an action", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        operationsPage([
          adminRecord(1),
          adminRecord(2),
          adminRecord(3),
        ]) as never
      )
      .mockResolvedValueOnce(
        operationsPage([adminRecord(3), adminRecord(4)]) as never
      );

    const first = await getAdminActionHistoryPage(network, VAULT_ID, {
      limit: 2,
    });
    const second = await getAdminActionHistoryPage(network, VAULT_ID, {
      limit: 2,
      cursor: first.nextCursor,
    });

    const requested = new URL(vi.mocked(fetch).mock.calls[1]![0] as string);
    expect(requested.searchParams.get("cursor")).toBe("1002");
    expect(first.actions.map((a) => a.id)).toEqual(["op1", "op2"]);
    expect(second.actions.map((a) => a.id)).toEqual(["op3", "op4"]);
  });

  it("returns a cursor when the page budget runs out before the limit", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      operationsPage(
        [unrelatedRecord(1), unrelatedRecord(2)],
        "https://horizon-testnet.stellar.org/operations?cursor=NEXT"
      ) as never
    );

    const page = await getAdminActionHistoryPage(network, VAULT_ID, {
      maxPages: 1,
    });

    expect(page.actions).toEqual([]);
    expect(page.nextCursor).toBe(cursorOf("1002"));
  });

  it("returns no cursor once Horizon runs out of operations", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        operationsPage(
          [adminRecord(1)],
          "https://horizon-testnet.stellar.org/operations?cursor=NEXT"
        ) as never
      )
      .mockResolvedValueOnce(operationsPage([]) as never);

    const page = await getAdminActionHistoryPage(network, VAULT_ID);

    expect(page.actions).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
  });

  it("returns no cursor when the last page has no next link", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      operationsPage([adminRecord(1)]) as never
    );

    const page = await getAdminActionHistoryPage(network, VAULT_ID);

    expect(page.nextCursor).toBeNull();
  });

  it.each([
    "not base64 json",
    Buffer.from("[]").toString("base64url"),
    Buffer.from("null").toString("base64url"),
    Buffer.from(JSON.stringify({ p: 12 })).toString("base64url"),
    Buffer.from(JSON.stringify({ p: "../etc" })).toString("base64url"),
  ])("rejects the malformed cursor %s before any request", async (cursor) => {
    await expect(
      getAdminActionHistoryPage(network, VAULT_ID, { cursor })
    ).rejects.toBeInstanceOf(InvalidAdminHistoryCursorError);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("getRpcAdminHistory", () => {
  const NEW_ADMIN = "GC7MCAT5QBXWXOUDN57SFAM3T353J7KMNVDRK4J5ZSILUJVRL7M3OUIN";
  const OLD_ADAPTER =
    "CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526";
  const NEW_ADAPTER =
    "CABAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAFNSZ";

  function adminEvent(
    action: string,
    value: xdr.ScVal,
    ledgerClosedAt = "2026-08-27T20:00:00Z",
    schemaVersion: number | null = 1
  ): rpc.Api.EventResponse {
    return {
      type: "contract",
      ledger: 100,
      ledgerClosedAt,
      id: "0000000100000000-0000000001",
      pagingToken: "0000000100000000-0000000001",
      topic: [
        xdr.ScVal.scvSymbol("admin"),
        xdr.ScVal.scvSymbol(action),
        ...(schemaVersion === null ? [] : [xdr.ScVal.scvU32(schemaVersion)]),
      ],
      value,
      inSuccessfulContractCall: true,
      txHash: "HASH",
    } as unknown as rpc.Api.EventResponse;
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("filters on both legacy and versioned admin topic shapes", async () => {
    // Soroban RPC's getEvents topic filter matches an event's topic array by
    // exact segment count, so both shapes need their own filter. A filter
    // missing the final wildcard would match zero real events, passing every
    // other test here only because they mock getEvents directly.
    const getEventsSpy = vi
      .spyOn(rpc.Server.prototype, "getEvents")
      .mockResolvedValueOnce({
        events: [adminEvent("paused", xdr.ScVal.scvBool(true))],
        latestLedger: 100,
      } as never);

    await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    const [request] = getEventsSpy.mock.calls[0]!;
    const filters = (request as { filters: rpc.Api.EventFilter[] }).filters;
    expect(filters).toHaveLength(2);
    expect(filters[0]!.topics![0]).toHaveLength(2);
    expect(filters[0]!.topics![0]![1]).toBe("*");
    expect(filters[1]!.topics![0]).toHaveLength(3);
    expect(filters[1]!.topics![0]![1]).toBe("*");
    expect(filters[1]!.topics![0]![2]).toBe("*");
  });

  it("parses a legacy unversioned admin event", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        adminEvent(
          "paused",
          xdr.ScVal.scvBool(true),
          "2026-08-27T20:00:00Z",
          null
        ),
      ],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions[0]).toMatchObject({
      action: "paused",
      payload: { paused: true },
    });
  });

  it("skips unknown schema versions and warns with each version and count", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        adminEvent(
          "paused",
          xdr.ScVal.scvBool(true),
          "2026-08-27T20:00:00Z",
          2
        ),
        adminEvent(
          "paused",
          xdr.ScVal.scvBool(true),
          "2026-08-27T20:00:00Z",
          2
        ),
        adminEvent(
          "paused",
          xdr.ScVal.scvBool(true),
          "2026-08-27T20:00:00Z",
          3
        ),
        adminEvent("paused", xdr.ScVal.scvBool(false)),
      ],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("schema version 2"),
      { version: 2, count: 2 }
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("schema version 3"),
      { version: 3, count: 1 }
    );
  });

  it("parses a paused event", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [adminEvent("paused", xdr.ScVal.scvBool(true))],
      latestLedger: 100,
      cursor: "next-cursor",
    } as never);

    const { actions, nextCursor } = await getRpcAdminHistory(
      network.rpcUrl,
      VAULT_ID
    );

    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      action: "paused",
      ledgerSequence: 100,
      payload: { paused: true },
    });
    expect(actions[0]!.timestamp).toEqual(new Date("2026-08-27T20:00:00Z"));
    expect(nextCursor).toBe("next-cursor");
  });

  it.each([
    ["0000000100000000-0000000002", 2],
    ["0000000100000000-0000000000", 0],
    ["0000000100000000-0000000012", 12],
  ])("sets eventIndex from the event id %s", async (id, expected) => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [{ ...adminEvent("paused", xdr.ScVal.scvBool(true)), id }],
      latestLedger: 100,
      cursor: "",
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions[0]!.eventIndex).toBe(expected);
  });

  it("omits eventIndex when the event id has no trailing index", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        {
          ...adminEvent("paused", xdr.ScVal.scvBool(true)),
          id: "0000000100000000",
        },
      ],
      latestLedger: 100,
      cursor: "",
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions).toHaveLength(1);
    expect(actions[0]).not.toHaveProperty("eventIndex");
  });

  it("parses a transfer event", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [adminEvent("transfer", Address.fromString(NEW_ADMIN).toScVal())],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions[0]).toMatchObject({
      action: "transfer",
      payload: { newAdmin: NEW_ADMIN },
    });
  });

  it("parses an accept event", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [adminEvent("accept", Address.fromString(NEW_ADMIN).toScVal())],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions[0]).toMatchObject({
      action: "accept",
      payload: { newAdmin: NEW_ADMIN },
    });
  });

  it("parses an adapter event", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        adminEvent("adapter", Address.fromString(NEW_ADAPTER).toScVal()),
      ],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions[0]).toMatchObject({
      action: "adapter",
      payload: { newAdapter: NEW_ADAPTER },
    });
  });

  it("parses a migrate event with old and new adapter addresses", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        adminEvent(
          "migrate",
          xdr.ScVal.scvVec([
            Address.fromString(OLD_ADAPTER).toScVal(),
            Address.fromString(NEW_ADAPTER).toScVal(),
          ])
        ),
      ],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions[0]).toMatchObject({
      action: "migrate",
      payload: { oldAdapter: OLD_ADAPTER, newAdapter: NEW_ADAPTER },
    });
  });

  it("parses a mig_begin event with target adapter and earliest ledger", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        adminEvent(
          "mig_begin",
          xdr.ScVal.scvVec([
            Address.fromString(NEW_ADAPTER).toScVal(),
            xdr.ScVal.scvU32(17380),
          ])
        ),
      ],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions[0]).toMatchObject({
      action: "mig_begin",
      payload: { newAdapter: NEW_ADAPTER, earliestLedger: 17380 },
    });
  });

  it("parses a mig_begin event whose earliest ledger is encoded as a u64", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        adminEvent(
          "mig_begin",
          xdr.ScVal.scvVec([
            Address.fromString(NEW_ADAPTER).toScVal(),
            xdr.ScVal.scvU64(xdr.Uint64.fromString("17380")),
          ])
        ),
      ],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions[0]).toMatchObject({
      action: "mig_begin",
      payload: { newAdapter: NEW_ADAPTER, earliestLedger: 17380 },
    });
  });

  it("parses rescue, cap, and mig_canc RPC admin events (#1577)", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        adminEvent(
          "rescue",
          xdr.ScVal.scvVec([
            Address.fromString(OLD_ADAPTER).toScVal(),
            Address.fromString(NEW_ADMIN).toScVal(),
            nativeToScVal(50_000_000n, { type: "i128" }),
          ])
        ),
        adminEvent("cap", nativeToScVal(1_000_000_000_000n, { type: "i128" })),
        adminEvent("mig_canc", Address.fromString(NEW_ADAPTER).toScVal()),
      ],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions).toHaveLength(3);
    expect(actions[0]).toMatchObject({
      action: "rescue",
      payload: {
        token: OLD_ADAPTER,
        to: NEW_ADMIN,
        amount: "50000000",
      },
    });
    expect(actions[1]).toMatchObject({
      action: "cap",
      payload: { cap: "1000000000000" },
    });
    expect(actions[2]).toMatchObject({
      action: "mig_canc",
      payload: { cancelledAdapter: NEW_ADAPTER },
    });
  });

  it("summarizes Horizon rescue_token, set_total_deposit_cap, and cancel_migration invocations (#1577)", () => {
    expect(
      summarizeAction("rescue_token", [
        { type: "scvAddress", value: VAULT_ID },
        { type: "scvSymbol", value: "rescue_token" },
        { type: "scvAddress", value: OLD_ADAPTER },
        { type: "scvAddress", value: NEW_ADMIN },
        { type: "scvI128", value: "50000000" },
      ])
    ).toContain("tokens rescued: 50000000");
    expect(
      summarizeAction("set_total_deposit_cap", [
        { type: "scvAddress", value: VAULT_ID },
        { type: "scvSymbol", value: "set_total_deposit_cap" },
        { type: "scvI128", value: "1000000000000" },
      ])
    ).toBe("total deposit cap set to 1000000000000");
    expect(
      summarizeAction("cancel_migration", [
        { type: "scvAddress", value: VAULT_ID },
        { type: "scvSymbol", value: "cancel_migration" },
      ])
    ).toBe("Pending migration cancelled");
  });

  it("falls back to generic summaries when rescue or cap params are missing", () => {
    expect(
      summarizeAction("rescue_token", [
        { type: "scvAddress", value: VAULT_ID },
        { type: "scvSymbol", value: "rescue_token" },
      ])
    ).toBe("tokens rescued");
    expect(
      summarizeAction("set_total_deposit_cap", [
        { type: "scvAddress", value: VAULT_ID },
        { type: "scvSymbol", value: "set_total_deposit_cap" },
      ])
    ).toBe("total deposit cap updated");
  });

  it("skips malformed rescue, cap, and mig_canc RPC admin events", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        adminEvent(
          "rescue",
          xdr.ScVal.scvVec([Address.fromString(OLD_ADAPTER).toScVal()])
        ),
        adminEvent(
          "rescue",
          xdr.ScVal.scvVec([
            Address.fromString(OLD_ADAPTER).toScVal(),
            Address.fromString(NEW_ADMIN).toScVal(),
            xdr.ScVal.scvSymbol("not-an-amount"),
          ])
        ),
        adminEvent("rescue", xdr.ScVal.scvBool(true)),
        adminEvent("cap", xdr.ScVal.scvSymbol("not-an-amount")),
        adminEvent("mig_canc", xdr.ScVal.scvU32(1)),
      ],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions).toHaveLength(0);
  });

  it("skips a mig_begin event whose value is not a vec", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [adminEvent("mig_begin", xdr.ScVal.scvBool(true))],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions).toHaveLength(0);
  });

  it("skips a mig_begin event with fewer than two vec items", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        adminEvent(
          "mig_begin",
          xdr.ScVal.scvVec([Address.fromString(NEW_ADAPTER).toScVal()])
        ),
      ],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions).toHaveLength(0);
  });

  it("skips a mig_begin event whose adapter cannot be parsed", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        adminEvent(
          "mig_begin",
          xdr.ScVal.scvVec([xdr.ScVal.scvBool(true), xdr.ScVal.scvU32(17380)])
        ),
      ],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions).toHaveLength(0);
  });

  it("skips a mig_begin event whose ledger is neither a u32 nor a u64", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        adminEvent(
          "mig_begin",
          xdr.ScVal.scvVec([
            Address.fromString(NEW_ADAPTER).toScVal(),
            xdr.ScVal.scvBool(true),
          ])
        ),
      ],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions).toHaveLength(0);
  });

  it("skips events with an unrecognised action symbol", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [adminEvent("unknown_action", xdr.ScVal.scvBool(true))],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions).toHaveLength(0);
  });

  it("skips a migrate event with fewer than two vec items", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        adminEvent("migrate", xdr.ScVal.scvVec([xdr.ScVal.scvBool(true)])),
      ],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions).toHaveLength(0);
  });

  it("skips a paused event whose value is not a bool", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [adminEvent("paused", xdr.ScVal.scvSymbol("not-a-bool"))],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions).toHaveLength(0);
  });

  it("omits timestamp when ledgerClosedAt is not provided", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [adminEvent("paused", xdr.ScVal.scvBool(true), "")],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions[0]!.timestamp).toBeUndefined();
  });

  it("uses a cursor request instead of startLedger when a cursor is supplied", async () => {
    const spy = vi
      .spyOn(rpc.Server.prototype, "getEvents")
      .mockResolvedValueOnce({ events: [], latestLedger: 100 } as never);

    await getRpcAdminHistory(network.rpcUrl, VAULT_ID, {
      cursor: "some-cursor",
    });

    const callArgs = spy.mock.calls[0]![0] as Record<string, unknown>;
    expect(callArgs.cursor).toBe("some-cursor");
    expect(callArgs).not.toHaveProperty("startLedger");
  });

  it("parses op_set events for setting and clearing the operator", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        adminEvent("op_set", Address.fromString(NEW_ADMIN).toScVal()),
        adminEvent("op_set", xdr.ScVal.scvVoid()),
      ],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions).toHaveLength(2);
    expect(actions[0]).toMatchObject({
      action: "op_set",
      payload: { operator: NEW_ADMIN },
    });
    expect(actions[1]).toMatchObject({
      action: "op_set",
      payload: { operator: null },
    });
  });

  it("parses adpt_appr and adpt_rev events with the adapter address", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        adminEvent("adpt_appr", Address.fromString(NEW_ADAPTER).toScVal()),
        adminEvent("adpt_rev", Address.fromString(NEW_ADAPTER).toScVal()),
      ],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions).toHaveLength(2);
    expect(actions[0]).toMatchObject({
      action: "adpt_appr",
      payload: { adapter: NEW_ADAPTER },
    });
    expect(actions[1]).toMatchObject({
      action: "adpt_rev",
      payload: { adapter: NEW_ADAPTER },
    });
  });

  it("summarizes operator and adapter approval Horizon actions", () => {
    expect(
      summarizeAction("set_operator", [
        { type: "Address", value: VAULT_ID },
        { type: "Sym", value: "set_operator" },
        { type: "Address", value: NEW_ADMIN },
      ])
    ).toContain("Operator set to");
    expect(summarizeAction("clear_operator", [])).toBe("Operator cleared");
    expect(
      summarizeAction("approve_adapter", [
        { type: "Address", value: VAULT_ID },
        { type: "Sym", value: "approve_adapter" },
        { type: "Address", value: NEW_ADAPTER },
      ])
    ).toContain("Approved adapter");
    expect(
      summarizeAction("revoke_adapter", [
        { type: "Address", value: VAULT_ID },
        { type: "Sym", value: "revoke_adapter" },
        { type: "Address", value: NEW_ADAPTER },
      ])
    ).toContain("Revoked adapter");
  });

  it("drops op_set and adapter approval events whose value is not an address", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        adminEvent("op_set", xdr.ScVal.scvU32(1)),
        adminEvent("adpt_appr", xdr.ScVal.scvVoid()),
        adminEvent("adpt_rev", xdr.ScVal.scvU32(1)),
      ],
      latestLedger: 100,
    } as never);

    const { actions } = await getRpcAdminHistory(network.rpcUrl, VAULT_ID);

    expect(actions).toHaveLength(0);
  });

  it("reads the value argument after the caller in the summaries of caller-first calls", () => {
    const caller = { type: "Address", value: NEW_ADMIN };
    const sym = (name: string) => ({ type: "Sym", value: name });
    expect(
      summarizeAction("set_paused", [
        { type: "Address", value: VAULT_ID },
        sym("set_paused"),
        caller,
        { type: "Bool", value: true },
      ])
    ).toBe("Vault deposits paused");
    expect(
      summarizeAction("migrate_adapter", [
        { type: "Address", value: VAULT_ID },
        sym("migrate_adapter"),
        caller,
        { type: "Address", value: NEW_ADAPTER },
      ])
    ).toBe(
      `Migrated adapter to ${NEW_ADAPTER.slice(0, 8)}...${NEW_ADAPTER.slice(-4)}`
    );
    expect(
      summarizeAction("begin_migration", [
        { type: "Address", value: VAULT_ID },
        sym("begin_migration"),
        caller,
        { type: "Address", value: NEW_ADAPTER },
      ])
    ).toContain("Migration cooldown started for");
  });

  it("falls back to generic summaries when the operator or adapter param is not a string", () => {
    expect(
      summarizeAction("set_operator", [
        { type: "Address", value: VAULT_ID },
        { type: "Sym", value: "set_operator" },
        { type: "Bool", value: true },
      ])
    ).toBe("Operator updated");
    expect(summarizeAction("approve_adapter", [])).toBe("Adapter approved");
    expect(summarizeAction("revoke_adapter", [])).toBe("Adapter revoked");
  });
});
