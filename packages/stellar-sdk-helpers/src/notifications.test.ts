import { describe, expect, it } from "vitest";
import type { rpc } from "@stellar/stellar-sdk";
import {
  NOTIFICATION_KINDS,
  classifyEvent,
  type NotificationKind,
} from "./notifications";
import type { VaultEvent } from "./vault-events";

const ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const OTHER_ACCOUNT =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const ADAPTER_A = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const ADAPTER_B = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const TREASURY = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const TIMESTAMP = new Date("2026-08-01T12:00:00.000Z");

const BASE = {
  id: "0000001234-0000000001",
  ledgerSequence: 1234,
  transactionHash: "a".repeat(64),
  timestamp: TIMESTAMP,
};

describe("classifyEvent", () => {
  it("classifies paused=true as critical vault_paused for all", () => {
    const event: VaultEvent = { ...BASE, type: "paused", paused: true };
    const result = classifyEvent(event, ACCOUNT, "meridian-usdc");

    expect(result).toEqual({
      id: BASE.id,
      kind: "vault_paused",
      severity: "critical",
      audience: "all",
      vaultId: "meridian-usdc",
      ledger: BASE.ledgerSequence,
      timestamp: TIMESTAMP.toISOString(),
      txHash: BASE.transactionHash,
      data: { paused: true },
    });
  });

  it("classifies paused=false as info vault_resumed for all", () => {
    const event: VaultEvent = { ...BASE, type: "paused", paused: false };
    const result = classifyEvent(event, null);

    expect(result).toEqual({
      id: BASE.id,
      kind: "vault_resumed",
      severity: "info",
      audience: "all",
      vaultId: "",
      ledger: BASE.ledgerSequence,
      timestamp: TIMESTAMP.toISOString(),
      txHash: BASE.transactionHash,
      data: { paused: false },
    });
  });

  it("classifies migration_started as warning for all", () => {
    const event: VaultEvent = {
      ...BASE,
      type: "migration_started",
      newAdapter: ADAPTER_B,
      earliestLedger: 20_000,
    };
    const result = classifyEvent(event, null, "meridian-usdc");

    expect(result).toMatchObject({
      id: BASE.id,
      kind: "migration_started",
      severity: "warning",
      audience: "all",
      vaultId: "meridian-usdc",
      data: { newAdapter: ADAPTER_B, earliestLedger: 20_000 },
    });
  });

  it("classifies migration_completed as info for all", () => {
    const event: VaultEvent = {
      ...BASE,
      type: "migration_completed",
      oldAdapter: ADAPTER_A,
      newAdapter: ADAPTER_B,
    };
    const result = classifyEvent(event, null, "meridian-usdc");

    expect(result).toMatchObject({
      id: BASE.id,
      kind: "migration_completed",
      severity: "info",
      audience: "all",
      data: { oldAdapter: ADAPTER_A, newAdapter: ADAPTER_B },
    });
  });

  it("classifies adapter_changed as warning for all", () => {
    const event: VaultEvent = {
      ...BASE,
      type: "adapter_changed",
      newAdapter: ADAPTER_B,
    };
    const result = classifyEvent(event, null);

    expect(result).toMatchObject({
      kind: "adapter_changed",
      severity: "warning",
      audience: "all",
      data: { newAdapter: ADAPTER_B },
    });
  });

  it("classifies admin_transfer and admin_accept as warning admin_changed for all", () => {
    const transfer: VaultEvent = {
      ...BASE,
      type: "admin_transfer",
      newAdmin: OTHER_ACCOUNT,
    };
    const accept: VaultEvent = {
      ...BASE,
      type: "admin_accept",
      newAdmin: OTHER_ACCOUNT,
    };

    expect(classifyEvent(transfer, null)).toMatchObject({
      kind: "admin_changed",
      severity: "warning",
      audience: "all",
      data: { phase: "transfer", newAdmin: OTHER_ACCOUNT },
    });
    expect(classifyEvent(accept, null)).toMatchObject({
      kind: "admin_changed",
      severity: "warning",
      audience: "all",
      data: { phase: "accept", newAdmin: OTHER_ACCOUNT },
    });
  });

  it("classifies deposit only for the matching account", () => {
    const event: VaultEvent = {
      ...BASE,
      type: "deposit",
      caller: ACCOUNT,
      amount: "10000000",
      adapterSharesCredited: "10000000",
      sharesMinted: "10000000",
    };

    expect(classifyEvent(event, OTHER_ACCOUNT)).toBeNull();
    expect(classifyEvent(event, null)).toBeNull();
    expect(classifyEvent(event, ACCOUNT, "meridian-usdc")).toEqual({
      id: BASE.id,
      kind: "deposit_confirmed",
      severity: "info",
      audience: "account",
      vaultId: "meridian-usdc",
      ledger: BASE.ledgerSequence,
      timestamp: TIMESTAMP.toISOString(),
      txHash: BASE.transactionHash,
      data: {
        caller: ACCOUNT,
        amount: "10000000",
        adapterSharesCredited: "10000000",
        sharesMinted: "10000000",
      },
    });
  });

  it("classifies withdraw only for the matching account", () => {
    const event: VaultEvent = {
      ...BASE,
      type: "withdraw",
      caller: ACCOUNT,
      shares: "5000000",
      usdcOut: "5100000",
    };

    expect(classifyEvent(event, OTHER_ACCOUNT)).toBeNull();
    expect(classifyEvent(event, null)).toBeNull();
    expect(classifyEvent(event, ACCOUNT, "meridian-usdc")).toEqual({
      id: BASE.id,
      kind: "withdraw_confirmed",
      severity: "info",
      audience: "account",
      vaultId: "meridian-usdc",
      ledger: BASE.ledgerSequence,
      timestamp: TIMESTAMP.toISOString(),
      txHash: BASE.transactionHash,
      data: {
        caller: ACCOUNT,
        shares: "5000000",
        usdcOut: "5100000",
      },
    });
  });

  it("returns null for performance_fee and unknown events", () => {
    const perfFee: VaultEvent = {
      ...BASE,
      type: "performance_fee",
      caller: ACCOUNT,
      treasury: TREASURY,
      fee: "10000",
      treasuryShares: "9900",
    };
    const unknown: VaultEvent = {
      ...BASE,
      type: "unknown",
      raw: {} as rpc.Api.EventResponse,
    };

    expect(classifyEvent(perfFee, ACCOUNT)).toBeNull();
    expect(classifyEvent(unknown, ACCOUNT)).toBeNull();
  });

  it("produces the same id when classifying the same event twice", () => {
    const event: VaultEvent = { ...BASE, type: "paused", paused: true };
    const first = classifyEvent(event, ACCOUNT);
    const second = classifyEvent(event, ACCOUNT);

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first!.id).toBe(second!.id);
    expect(first!.id).toBe(event.id);
  });

  it("sets timestamp to null when the event has no timestamp", () => {
    const event: VaultEvent = {
      id: "0000001234-0000000002",
      ledgerSequence: 1234,
      transactionHash: "b".repeat(64),
      type: "paused",
      paused: true,
    };
    expect(classifyEvent(event, null)?.timestamp).toBeNull();
  });

  it("explicitly maps or ignores every VaultEvent type", () => {
    // Exhaustive map keyed by VaultEvent["type"]: adding a new variant to
    // VaultEvent without updating this test and classifyEvent fails to compile.
    const expectedByType: Record<
      VaultEvent["type"],
      { event: VaultEvent; expectedKind: NotificationKind | null }
    > = {
      deposit: {
        event: {
          ...BASE,
          type: "deposit",
          caller: ACCOUNT,
          amount: "1",
          adapterSharesCredited: "1",
          sharesMinted: "1",
        },
        expectedKind: "deposit_confirmed",
      },
      withdraw: {
        event: {
          ...BASE,
          type: "withdraw",
          caller: ACCOUNT,
          shares: "1",
          usdcOut: "1",
        },
        expectedKind: "withdraw_confirmed",
      },
      performance_fee: {
        event: {
          ...BASE,
          type: "performance_fee",
          caller: ACCOUNT,
          treasury: TREASURY,
          fee: "1",
          treasuryShares: "1",
        },
        expectedKind: null,
      },
      paused: {
        event: { ...BASE, type: "paused", paused: true },
        expectedKind: "vault_paused",
      },
      admin_transfer: {
        event: { ...BASE, type: "admin_transfer", newAdmin: OTHER_ACCOUNT },
        expectedKind: "admin_changed",
      },
      admin_accept: {
        event: { ...BASE, type: "admin_accept", newAdmin: OTHER_ACCOUNT },
        expectedKind: "admin_changed",
      },
      adapter_changed: {
        event: { ...BASE, type: "adapter_changed", newAdapter: ADAPTER_B },
        expectedKind: "adapter_changed",
      },
      migration_started: {
        event: {
          ...BASE,
          type: "migration_started",
          newAdapter: ADAPTER_B,
          earliestLedger: 20_000,
        },
        expectedKind: "migration_started",
      },
      migration_completed: {
        event: {
          ...BASE,
          type: "migration_completed",
          oldAdapter: ADAPTER_A,
          newAdapter: ADAPTER_B,
        },
        expectedKind: "migration_completed",
      },
      rescue: {
        event: {
          ...BASE,
          type: "rescue",
          token: OTHER_ACCOUNT,
          to: ACCOUNT,
          amount: "1",
        },
        expectedKind: null,
      },
      cap_changed: {
        event: { ...BASE, type: "cap_changed", cap: "1000" },
        expectedKind: null,
      },
      migration_cancelled: {
        event: {
          ...BASE,
          type: "migration_cancelled",
          cancelledAdapter: ADAPTER_B,
        },
        expectedKind: null,
      },
      unknown: {
        event: {
          ...BASE,
          type: "unknown",
          raw: {} as rpc.Api.EventResponse,
        },
        expectedKind: null,
      },
    };

    const kinds = new Set<string>(NOTIFICATION_KINDS);
    for (const { event, expectedKind } of Object.values(expectedByType)) {
      const notification = classifyEvent(event, ACCOUNT);
      if (expectedKind === null) {
        expect(notification).toBeNull();
      } else {
        expect(notification).not.toBeNull();
        expect(notification!.kind).toBe(expectedKind);
        expect(kinds.has(notification!.kind)).toBe(true);
      }
    }
  });
});
