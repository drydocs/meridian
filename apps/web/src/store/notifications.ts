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

interface NotificationStore {
  notifications: StoredNotification[];
  oldestLedgerByVault: Record<string, number>;
  ingest: (
    events: readonly VaultEvent[],
    vaultId: string,
    account: string | null,
    rangeStart: number,
    read?: boolean
  ) => void;
  markAllRead: () => void;
}

export const useNotificationStore = create<NotificationStore>()(
  persist(
    (set) => ({
      notifications: [],
      oldestLedgerByVault: {},
      ingest: (events, vaultId, account, rangeStart, read = false) =>
        set((state) => {
          const knownIds = new Set(state.notifications.map((item) => item.id));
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
            return [{ ...notification, read }];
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
      partialize: (state) => ({
        notifications: state.notifications,
        oldestLedgerByVault: state.oldestLedgerByVault,
      }),
    }
  )
);
