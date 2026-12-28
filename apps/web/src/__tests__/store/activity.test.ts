import { describe, it, expect, beforeEach } from "vitest";
import {
  ACTIVITY_LIMIT,
  STALE_PENDING_MS,
  migrateActivityStore,
  useActivityStore,
} from "../../store/activity";

const KEY = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

function pending(amount = "10") {
  return useActivityStore.getState().addPending({
    action: "deposit",
    amount,
    asset: "USDC",
    vaultId: "meridian-usdc",
    publicKey: KEY,
  });
}

beforeEach(() => {
  localStorage.clear();
  useActivityStore.setState({ activities: [], latestReceipt: null });
});

describe("useActivityStore", () => {
  it("records a new action as pending and makes it the latest receipt", () => {
    const id = pending();
    const { activities, latestReceipt } = useActivityStore.getState();

    expect(activities).toHaveLength(1);
    expect(activities[0]).toMatchObject({
      id,
      status: "pending",
      amount: "10",
    });
    expect(latestReceipt?.id).toBe(id);
  });

  it("marks an action confirmed with its transaction hash", () => {
    const id = pending();
    useActivityStore
      .getState()
      .updateActivity(id, { status: "confirmed", transactionHash: "abc123" });

    const { activities, latestReceipt } = useActivityStore.getState();
    expect(activities[0]).toMatchObject({
      status: "confirmed",
      transactionHash: "abc123",
    });
    expect(latestReceipt).toMatchObject({
      status: "confirmed",
      transactionHash: "abc123",
    });
  });

  it("marks an action failed with its error", () => {
    const id = pending();
    useActivityStore
      .getState()
      .updateActivity(id, { status: "failed", error: "rejected" });

    expect(useActivityStore.getState().activities[0]).toMatchObject({
      status: "failed",
      error: "rejected",
    });
  });

  it("marks an action submitted while preserving its transaction hash", () => {
    const id = pending();
    const hash = "a".repeat(64);
    useActivityStore.getState().updateActivity(id, {
      status: "submitted",
      transactionHash: hash,
      error: undefined,
    });

    expect(useActivityStore.getState().activities[0]).toMatchObject({
      status: "submitted",
      transactionHash: hash,
    });
  });

  it("marks stale hash-less pending entries failed on reconciliation while keeping recent or hashed ones", () => {
    const now = Date.parse("2026-12-16T12:00:00.000Z");
    const staleTs = new Date(now - STALE_PENDING_MS - 1_000).toISOString();
    const freshTs = new Date(now - 60_000).toISOString();

    useActivityStore.setState({
      activities: [
        {
          id: "stale-no-hash",
          action: "deposit",
          amount: "10",
          asset: "USDC",
          vaultId: "meridian-usdc",
          publicKey: KEY,
          timestamp: staleTs,
          status: "pending",
        },
        {
          id: "stale-with-hash",
          action: "deposit",
          amount: "20",
          asset: "USDC",
          vaultId: "meridian-usdc",
          publicKey: KEY,
          timestamp: staleTs,
          status: "pending",
          transactionHash: "b".repeat(64),
        },
        {
          id: "fresh-no-hash",
          action: "deposit",
          amount: "30",
          asset: "USDC",
          vaultId: "meridian-usdc",
          publicKey: KEY,
          timestamp: freshTs,
          status: "pending",
        },
      ],
      latestReceipt: null,
    });

    useActivityStore
      .getState()
      .reconcileStalePending(now, "Transaction did not finish signing.");

    const { activities } = useActivityStore.getState();
    expect(activities[0]).toMatchObject({
      id: "stale-no-hash",
      status: "failed",
      error: "Transaction did not finish signing.",
    });
    expect(activities[1]).toMatchObject({
      id: "stale-with-hash",
      status: "pending",
    });
    expect(activities[2]).toMatchObject({
      id: "fresh-no-hash",
      status: "pending",
    });
  });

  it("keeps only the newest actions, newest first", () => {
    for (let i = 0; i < ACTIVITY_LIMIT + 3; i++) pending(String(i));

    const { activities } = useActivityStore.getState();
    expect(activities).toHaveLength(ACTIVITY_LIMIT);
    expect(activities[0]?.amount).toBe(String(ACTIVITY_LIMIT + 2));
  });

  it("dismisses the receipt without removing the history", () => {
    pending();
    useActivityStore.getState().dismissReceipt();

    const { activities, latestReceipt } = useActivityStore.getState();
    expect(latestReceipt).toBeNull();
    expect(activities).toHaveLength(1);
  });

  it("keeps more than 20 entries up to ACTIVITY_LIMIT (500)", () => {
    expect(ACTIVITY_LIMIT).toBe(500);
    for (let i = 0; i < 25; i++) pending(String(i));
    expect(useActivityStore.getState().activities).toHaveLength(25);
  });

  it("migrates existing v1 persisted entries without data loss", () => {
    const legacy = {
      activities: [
        {
          id: "old-1",
          action: "deposit",
          amount: "50",
          asset: "USDC",
          vaultId: "meridian-usdc",
          publicKey: KEY,
          timestamp: "2026-10-01T00:00:00.000Z",
          status: "confirmed",
          transactionHash: "abc123",
        },
      ],
      latestReceipt: null,
    };
    const migrated = migrateActivityStore(legacy);
    expect(migrated.activities).toHaveLength(1);
    expect(migrated.activities[0]?.id).toBe("old-1");
  });

  it("clearForAccount removes only the specified account's entries", () => {
    const otherKey = "GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6";
    pending("10");
    useActivityStore.getState().addPending({
      action: "deposit",
      amount: "20",
      asset: "USDC",
      vaultId: "meridian-usdc",
      publicKey: otherKey,
    });

    useActivityStore.getState().clearForAccount(KEY);

    const { activities } = useActivityStore.getState();
    expect(activities).toHaveLength(1);
    expect(activities[0]?.publicKey).toBe(otherKey);
  });

  it("restores the history after a reload", async () => {
    const id = pending("25");
    useActivityStore
      .getState()
      .updateActivity(id, { status: "confirmed", transactionHash: "abc123" });

    // Simulate a reload: keep what was written to storage, drop the in-memory
    // state (which also rewrites storage), restore the stored copy and rehydrate.
    const stored = localStorage.getItem("meridian-local-activity");
    expect(stored).not.toBeNull();
    useActivityStore.setState({ activities: [], latestReceipt: null });
    localStorage.setItem("meridian-local-activity", stored!);
    expect(useActivityStore.getState().activities).toHaveLength(0);
    await useActivityStore.persist.rehydrate();

    const { activities } = useActivityStore.getState();
    expect(activities).toHaveLength(1);
    expect(activities[0]).toMatchObject({
      id,
      amount: "25",
      status: "confirmed",
      transactionHash: "abc123",
    });
  });
});
