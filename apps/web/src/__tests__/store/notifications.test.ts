import { beforeEach, describe, expect, it } from "vitest";
import type { Notification } from "@meridian/stellar-sdk-helpers";
import {
  ANONYMOUS_ACCOUNT,
  NOTIFICATION_LIMIT,
  NOTIFICATION_STORAGE_KEY,
  NOTIFICATION_STORAGE_VERSION,
  selectUnreadCount,
  useNotificationsStore,
} from "../../store/notifications";

const ACCOUNT_A = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const ACCOUNT_B = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

function makeNotification(overrides: Partial<Notification> = {}): Notification {
  const id = overrides.id ?? "evt-1";
  return {
    id,
    kind: "deposit_confirmed",
    severity: "info",
    audience: "account",
    vaultId: "meridian-usdc",
    ledger: 100,
    timestamp: "2026-12-19T00:00:00.000Z",
    txHash: `tx-${id}`,
    data: {},
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  useNotificationsStore.setState({ accounts: {} });
});

describe("useNotificationsStore", () => {
  it("stores a notification once even when ingested twice", () => {
    const item = makeNotification({ id: "evt-dup", ledger: 120 });

    useNotificationsStore.getState().ingest(ACCOUNT_A, [item, item]);
    useNotificationsStore.getState().ingest(ACCOUNT_A, [item]);

    const bucket = useNotificationsStore.getState().accounts[ACCOUNT_A];
    expect(bucket?.items).toHaveLength(1);
    expect(bucket?.items[0]?.id).toBe("evt-dup");
    expect(useNotificationsStore.getState().unreadCount(ACCOUNT_A)).toBe(1);
  });

  it("keeps only the newest 200 items", () => {
    const batch = Array.from({ length: NOTIFICATION_LIMIT + 25 }, (_, i) =>
      makeNotification({ id: `evt-${i + 1}`, ledger: i + 1 })
    );

    useNotificationsStore.getState().ingest(ACCOUNT_A, batch);

    const bucket = useNotificationsStore.getState().accounts[ACCOUNT_A];
    expect(bucket?.items).toHaveLength(NOTIFICATION_LIMIT);
    expect(bucket?.items[0]?.ledger).toBe(NOTIFICATION_LIMIT + 25);
    expect(bucket?.items[NOTIFICATION_LIMIT - 1]?.ledger).toBe(26);
    expect(bucket?.cursor).toBe(NOTIFICATION_LIMIT + 25);
  });

  it("tracks unread counts including critical items until read and marks single items read", () => {
    const infoItem = makeNotification({
      id: "evt-info",
      kind: "deposit_confirmed",
      severity: "info",
      ledger: 100,
    });
    const criticalItem = makeNotification({
      id: "evt-crit",
      kind: "vault_paused",
      severity: "critical",
      audience: "all",
      ledger: 105,
    });

    useNotificationsStore
      .getState()
      .ingest(ACCOUNT_A, [infoItem, criticalItem]);

    expect(useNotificationsStore.getState().unreadCount(ACCOUNT_A)).toBe(2);
    expect(selectUnreadCount(ACCOUNT_A)(useNotificationsStore.getState())).toBe(
      2
    );

    useNotificationsStore.getState().markRead(ACCOUNT_A, "evt-info");
    expect(useNotificationsStore.getState().unreadCount(ACCOUNT_A)).toBe(1);

    useNotificationsStore.getState().markRead(ACCOUNT_A, "evt-crit");
    expect(useNotificationsStore.getState().unreadCount(ACCOUNT_A)).toBe(0);
  });

  it("markAllRead sets the unread count to 0 for that account only", () => {
    useNotificationsStore.getState().ingest(ACCOUNT_A, [
      makeNotification({ id: "a-1", ledger: 100 }),
      makeNotification({
        id: "a-2",
        kind: "vault_paused",
        severity: "critical",
        ledger: 101,
      }),
    ]);
    useNotificationsStore
      .getState()
      .ingest(ACCOUNT_B, [makeNotification({ id: "b-1", ledger: 200 })]);

    useNotificationsStore.getState().markAllRead(ACCOUNT_A);

    expect(useNotificationsStore.getState().unreadCount(ACCOUNT_A)).toBe(0);
    expect(useNotificationsStore.getState().unreadCount(ACCOUNT_B)).toBe(1);
  });

  it("never moves cursor backwards on older events or clear", () => {
    useNotificationsStore
      .getState()
      .ingest(ACCOUNT_A, [makeNotification({ id: "evt-200", ledger: 200 })]);
    expect(useNotificationsStore.getState().accounts[ACCOUNT_A]?.cursor).toBe(
      200
    );

    useNotificationsStore
      .getState()
      .ingest(ACCOUNT_A, [makeNotification({ id: "evt-150", ledger: 150 })], {
        cursor: 120,
      });
    expect(useNotificationsStore.getState().accounts[ACCOUNT_A]?.cursor).toBe(
      200
    );

    useNotificationsStore.getState().clear(ACCOUNT_A);
    const bucket = useNotificationsStore.getState().accounts[ACCOUNT_A];
    expect(bucket?.items).toEqual([]);
    expect(bucket?.readIds).toEqual([]);
    expect(bucket?.cursor).toBe(200);
  });

  it("stores anonymous notifications under the anonymous key when no wallet is connected", () => {
    useNotificationsStore
      .getState()
      .ingest(null, [makeNotification({ id: "anon-1", ledger: 50 })]);

    expect(
      useNotificationsStore.getState().accounts[ANONYMOUS_ACCOUNT]?.items
    ).toHaveLength(1);
    expect(useNotificationsStore.getState().unreadCount(null)).toBe(1);
    expect(
      useNotificationsStore.getState().unreadCount(ANONYMOUS_ACCOUNT)
    ).toBe(1);
  });

  it("persists under meridian-notifications v1, survives rehydrate, and never leaks between accounts", async () => {
    useNotificationsStore
      .getState()
      .ingest(ACCOUNT_A, [makeNotification({ id: "a-only", ledger: 300 })]);
    useNotificationsStore
      .getState()
      .ingest(ACCOUNT_B, [makeNotification({ id: "b-only", ledger: 400 })]);
    useNotificationsStore.getState().markRead(ACCOUNT_B, "b-only");

    const raw = localStorage.getItem(NOTIFICATION_STORAGE_KEY);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!) as { version: number };
    expect(parsed.version).toBe(NOTIFICATION_STORAGE_VERSION);

    // Simulate reload: clear in-memory state, restore persisted payload, rehydrate.
    useNotificationsStore.setState({ accounts: {} });
    localStorage.setItem(NOTIFICATION_STORAGE_KEY, raw!);
    expect(useNotificationsStore.getState().accounts).toEqual({});

    await useNotificationsStore.persist.rehydrate();

    const state = useNotificationsStore.getState();
    expect(state.accounts[ACCOUNT_A]?.items.map((i) => i.id)).toEqual([
      "a-only",
    ]);
    expect(state.accounts[ACCOUNT_A]?.cursor).toBe(300);
    expect(state.unreadCount(ACCOUNT_A)).toBe(1);

    expect(state.accounts[ACCOUNT_B]?.items.map((i) => i.id)).toEqual([
      "b-only",
    ]);
    expect(state.accounts[ACCOUNT_B]?.cursor).toBe(400);
    expect(state.unreadCount(ACCOUNT_B)).toBe(0);
  });
});
