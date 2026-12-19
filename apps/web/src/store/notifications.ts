import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  classifyEvent,
  type Notification as VaultNotification,
  type NotificationKind,
  type NotificationSeverity,
  type VaultEvent,
} from "@meridian/stellar-sdk-helpers";

export type { NotificationKind, NotificationSeverity };

export interface StoredNotification extends VaultNotification {
  read: boolean;
}

const UNMUTABLE_KINDS = new Set<NotificationKind>([
  "vault_paused",
  "admin_changed",
]);

interface NotificationStore {
  notifications: StoredNotification[];
  oldestLedgerByVault: Record<string, number>;
  muted: Record<string, NotificationKind[]>;
  ingest: (
    events: readonly VaultEvent[],
    vaultId: string,
    account: string | null,
    rangeStart: number,
    read?: boolean
  ) => void;
  setMuted: (
    account: string | null,
    kind: NotificationKind,
    muted: boolean
  ) => void;
  markAllRead: () => void;
}

export const useNotificationStore = create<NotificationStore>()(
  persist(
    (set) => ({
      notifications: [],
      oldestLedgerByVault: {},
      muted: {},
      ingest: (events, vaultId, account, rangeStart, read = false) =>
        set((state) => {
          const knownIds = new Set(state.notifications.map((item) => item.id));
          const mutedKinds = new Set(state.muted[account ?? ""] ?? []);
          const incoming = events.flatMap((event) => {
            const notification = classifyEvent(
              {
                ...event,
                ...(event.timestamp
                  ? { timestamp: new Date(String(event.timestamp)) }
                  : {}),
              },
              account,
              vaultId
            );
            if (!notification || knownIds.has(notification.id)) return [];
            knownIds.add(notification.id);
            return [
              {
                ...notification,
                read: read || mutedKinds.has(notification.kind),
              },
            ];
          });
          return {
            notifications: [...state.notifications, ...incoming].sort(
              (a, b) => b.ledger - a.ledger || b.id.localeCompare(a.id)
            ),
            oldestLedgerByVault: {
              ...state.oldestLedgerByVault,
              [vaultId]: Math.min(
                state.oldestLedgerByVault[vaultId] ?? rangeStart,
                rangeStart
              ),
            },
          };
        }),
      setMuted: (account, kind, isMuted) => {
        if (UNMUTABLE_KINDS.has(kind)) return;
        const accountKey = account ?? "";
        set((state) => {
          const kinds = new Set(state.muted[accountKey] ?? []);
          if (isMuted) kinds.add(kind);
          else kinds.delete(kind);
          return {
            muted: { ...state.muted, [accountKey]: Array.from(kinds) },
            ...(isMuted
              ? {
                  notifications: state.notifications.map((item) =>
                    item.kind === kind && !item.read
                      ? { ...item, read: true }
                      : item
                  ),
                }
              : {}),
          };
        });
      },
      markAllRead: () =>
        set((state) => ({
          notifications: state.notifications.map((item) =>
            item.read ? item : { ...item, read: true }
          ),
        })),
    }),
    {
      name: "meridian-notifications",
      storage: createJSONStorage(() => localStorage),
      version: 2,
      migrate: (persistedState, version) => {
        const state = (persistedState ?? {}) as Partial<NotificationStore>;
        if (version < 2) {
          return { ...state, muted: {} };
        }
        return { ...state, muted: state.muted ?? {} };
      },
      partialize: (state) => ({
        notifications: state.notifications,
        oldestLedgerByVault: state.oldestLedgerByVault,
        muted: state.muted,
      }),
    }
  )
);
