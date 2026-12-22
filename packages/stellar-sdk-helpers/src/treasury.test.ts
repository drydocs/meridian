import { Address, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { VAULT_REGISTRY } from "@meridian/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./tx", () => ({ simulateView: vi.fn() }));

import { simulateView } from "./tx";
import {
  collectTreasuryFees,
  fetchTreasurySummary,
  parseEventIndex,
  sumTreasuryFees,
  TreasuryUnavailableError,
} from "./treasury";

const NETWORK = {
  network: "testnet" as const,
  rpcUrl: "https://soroban-testnet.stellar.org",
  passphrase: "Test SDF Network ; September 2015",
};
const TESTNET_USDC_VAULT = VAULT_REGISTRY.testnet.USDC;
if (!TESTNET_USDC_VAULT) {
  throw new Error("Missing testnet USDC vault fixture");
}
const VAULT_ID = TESTNET_USDC_VAULT.vault;
const TREASURY = "GC7MCAT5QBXWXOUDN57SFAM3T353J7KMNVDRK4J5ZSILUJVRL7M3OUIN";
const OLD_TREASURY = VAULT_ID;

function feeEvent(
  id: string,
  ledger: number,
  treasury: string,
  fee: bigint,
  shares: bigint
): rpc.Api.EventResponse {
  return {
    type: "contract",
    ledger,
    ledgerClosedAt: "2026-08-27T20:00:00Z",
    id,
    pagingToken: id,
    topic: [xdr.ScVal.scvSymbol("perf_fee"), xdr.ScVal.scvU32(1)],
    value: xdr.ScVal.scvVec([
      Address.fromString(TREASURY).toScVal(),
      Address.fromString(treasury).toScVal(),
      nativeToScVal(fee, { type: "i128" }),
      nativeToScVal(shares, { type: "i128" }),
    ]),
    inSuccessfulContractCall: true,
    txHash: `tx-${id}`,
  } as unknown as rpc.Api.EventResponse;
}

function depositEvent(id: string, ledger: number): rpc.Api.EventResponse {
  return {
    ...feeEvent(id, ledger, TREASURY, 1n, 1n),
    topic: [xdr.ScVal.scvSymbol("paused"), xdr.ScVal.scvU32(1)],
  } as unknown as rpc.Api.EventResponse;
}

function stubChain() {
  vi.mocked(simulateView).mockImplementation(async (_s, _c, _p, method) =>
    method === "get_treasury" ? TREASURY : 5_000_000n
  );
  vi.spyOn(rpc.Server.prototype, "getLatestLedger").mockResolvedValue({
    sequence: 50_000,
  } as never);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(simulateView).mockReset();
});

describe("parseEventIndex", () => {
  it("reads the index after the ledger part of the event id", () => {
    expect(parseEventIndex("0000000012345678901-0000000007")).toBe(7);
    expect(parseEventIndex("no-index-here")).toBe(0);
  });
});

describe("fetchTreasurySummary", () => {
  it("aggregates fee events, ignores other events and flags a foreign treasury", async () => {
    stubChain();
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [
        feeEvent("0001-0000000000", 100, TREASURY, 1_000n, 900n),
        depositEvent("0002-0000000001", 101),
        feeEvent("0003-0000000002", 102, OLD_TREASURY, 250n, 200n),
      ],
      cursor: "c1",
    } as never);

    const summary = await fetchTreasurySummary({
      contractId: VAULT_ID,
      shareTokenId: VAULT_ID,
      network: NETWORK,
      startLedger: 100,
      endLedger: 200,
      pageSize: 50,
    });

    expect(summary.treasury).toBe(TREASURY);
    expect(summary.treasuryShareBalance).toBe("5000000");
    expect(summary.events).toHaveLength(2);
    expect(summary.events.map((e) => e.treasuryMismatch)).toEqual([
      false,
      true,
    ]);
    expect(summary.events[1]).toMatchObject({
      ledger: 102,
      eventIndex: 2,
      treasury: OLD_TREASURY,
    });
    expect(summary.totals).toEqual({
      feeStroops: "1250",
      treasurySharesStroops: "1100",
    });
    // A short page means the range is exhausted, whatever cursor the RPC sent.
    expect(summary.nextCursor).toBeUndefined();
  });

  it("returns a cursor for a full page and resumes from it", async () => {
    stubChain();
    const getEvents = vi
      .spyOn(rpc.Server.prototype, "getEvents")
      .mockResolvedValueOnce({
        events: [
          feeEvent("0001-0000000000", 100, TREASURY, 1n, 1n),
          feeEvent("0002-0000000000", 101, TREASURY, 2n, 2n),
        ],
        cursor: "c1",
      } as never)
      .mockResolvedValueOnce({
        events: [feeEvent("0003-0000000000", 102, TREASURY, 4n, 4n)],
        cursor: "c2",
      } as never);

    const first = await fetchTreasurySummary({
      contractId: VAULT_ID,
      shareTokenId: VAULT_ID,
      network: NETWORK,
      startLedger: 100,
      endLedger: 200,
      pageSize: 2,
    });
    expect(first.nextCursor).toBe("c1");

    const second = await fetchTreasurySummary({
      contractId: VAULT_ID,
      shareTokenId: VAULT_ID,
      network: NETWORK,
      cursor: first.nextCursor!,
      pageSize: 2,
    });
    expect(getEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: "c1", limit: 2 })
    );
    expect(second.events.map((e) => e.ledger)).toEqual([102]);
    expect(second.nextCursor).toBeUndefined();
  });

  it("defaults to the last day ending at the latest ledger", async () => {
    stubChain();
    const getEvents = vi
      .spyOn(rpc.Server.prototype, "getEvents")
      .mockResolvedValueOnce({ events: [], cursor: "" } as never);
    await fetchTreasurySummary({
      contractId: VAULT_ID,
      shareTokenId: VAULT_ID,
      network: NETWORK,
    });
    expect(getEvents).toHaveBeenCalledWith(
      expect.objectContaining({ startLedger: 32_721, endLedger: 50_000 })
    );
  });

  it("uses the share token registered for the requested vault", async () => {
    stubChain();
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValueOnce({
      events: [],
      cursor: "",
    } as never);

    await fetchTreasurySummary({ contractId: VAULT_ID, network: NETWORK });

    const balanceCall = vi
      .mocked(simulateView)
      .mock.calls.find(([, , , method]) => method === "balance");
    expect(balanceCall?.[1]).toBe(TESTNET_USDC_VAULT.shareToken);
  });

  it("does not use a different vault's share token for an unknown vault", async () => {
    await expect(
      fetchTreasurySummary({
        contractId: "CBOE7JPROCMUKQ4NJWPKCLBBQGHLTGV4X3463DHK4D7KX6KWXGZETAJL",
        network: NETWORK,
      })
    ).rejects.toThrow("No mUSDC contract is configured for vault");
    expect(simulateView).not.toHaveBeenCalled();
  });

  it("reports a vault without get_treasury as unavailable", async () => {
    vi.mocked(simulateView).mockRejectedValue(
      new Error("HostError: Error(WasmVm, MissingValue)")
    );
    await expect(
      fetchTreasurySummary({
        contractId: VAULT_ID,
        shareTokenId: VAULT_ID,
        network: NETWORK,
      })
    ).rejects.toBeInstanceOf(TreasuryUnavailableError);
  });

  it("does not mistake an RPC failure for a missing treasury", async () => {
    vi.mocked(simulateView).mockRejectedValue(new Error("rpc unavailable"));
    await expect(
      fetchTreasurySummary({
        contractId: VAULT_ID,
        shareTokenId: VAULT_ID,
        network: NETWORK,
      })
    ).rejects.toThrow("rpc unavailable");
  });

  it("fails when no mUSDC contract is known for the network", async () => {
    await expect(
      fetchTreasurySummary({
        contractId: VAULT_ID,
        network: { ...NETWORK, network: "futurenet" },
      })
    ).rejects.toThrow("No mUSDC contract");
  });
});

describe("sumTreasuryFees", () => {
  it("sums exactly beyond float precision", () => {
    const row = {
      id: "a",
      ledger: 1,
      txHash: "t",
      eventIndex: 0,
      caller: "c",
      treasury: "t",
      treasuryMismatch: false,
    };
    expect(
      sumTreasuryFees([
        { ...row, fee: "9007199254740993", treasuryShares: "1" },
        { ...row, fee: "2", treasuryShares: "1" },
      ])
    ).toEqual({ feeStroops: "9007199254740995", treasurySharesStroops: "2" });
  });
});

describe("collectTreasuryFees", () => {
  it("follows cursors and drops events past the requested range", async () => {
    stubChain();
    vi.spyOn(rpc.Server.prototype, "getEvents")
      .mockResolvedValueOnce({
        events: [
          feeEvent("0001-0000000000", 100, TREASURY, 1n, 1n),
          feeEvent("0002-0000000000", 150, TREASURY, 2n, 2n),
        ],
        cursor: "c1",
      } as never)
      .mockResolvedValueOnce({
        events: [
          feeEvent("0003-0000000000", 200, TREASURY, 4n, 4n),
          feeEvent("0004-0000000000", 300, TREASURY, 8n, 8n),
        ],
        cursor: "c2",
      } as never);

    const report = await collectTreasuryFees({
      contractId: VAULT_ID,
      shareTokenId: VAULT_ID,
      network: NETWORK,
      fromLedger: 100,
      toLedger: 250,
      pageSize: 2,
    });
    expect(report.events.map((e) => e.ledger)).toEqual([100, 150, 200]);
    expect(report.totals.feeStroops).toBe("7");
  });

  it("returns the same rows as a single-page fetch of the range", async () => {
    stubChain();
    const events = [
      feeEvent("0001-0000000000", 100, TREASURY, 1n, 1n),
      feeEvent("0002-0000000003", 150, OLD_TREASURY, 2n, 2n),
    ];
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValue({
      events,
      cursor: "c",
    } as never);

    const page = await fetchTreasurySummary({
      contractId: VAULT_ID,
      shareTokenId: VAULT_ID,
      network: NETWORK,
      startLedger: 100,
      endLedger: 200,
    });
    const report = await collectTreasuryFees({
      contractId: VAULT_ID,
      shareTokenId: VAULT_ID,
      network: NETWORK,
      fromLedger: 100,
      toLedger: 200,
    });
    expect(report.events).toEqual(page.events);
    expect(report.totals).toEqual(page.totals);
  });

  it("rejects an inverted range", async () => {
    await expect(
      collectTreasuryFees({
        contractId: VAULT_ID,
        shareTokenId: VAULT_ID,
        network: NETWORK,
        fromLedger: 10,
        toLedger: 5,
      })
    ).rejects.toThrow(RangeError);
  });
});
