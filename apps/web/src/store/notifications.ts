import type { Notification } from "@meridian/stellar-sdk-helpers";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export const ANONYMOUS_ACCOUNT = "anonymous";
export const NOTIFICATION_LIMIT = 200;
export const NOTIFICATION_STORAGE_KEY = "meridian-notifications";
export const NOTIFICATION_STORAGE_VERSION = 1;

export interface AccountNotifications {
  items: Notification[];
  readIds: string[];
  cursor: number | null;
}

export interface IngestOptions {
  markRead?: boolean;
  cursor?: number;
}

export interface NotificationsStore {
  accounts: Record<string, AccountNotifications>;
  ingest: (
    account: string | null,
    items: Notification[],
    options?: IngestOptions
  ) => void;
  markRead: (account: string | null, id: string) => void;
  markAllRead: (account: string | null) => void;
  clear: (account: string | null) => void;
  unreadCount: (account: string | null) => number;
}

export function resolveNotificationAccount(
  account: string | null | undefined
): string {
  return typeof account === "string" && account.trim().length > 0
    ? account
    : ANONYMOUS_ACCOUNT;
}

function compareNewestFirst(a: Notification, b: Notification): number {
  if (b.ledger !== a.ledger) {
    return b.ledger - a.ledger;
  }
  const timeA = a.timestamp ? Date.parse(a.timestamp) : NaN;
  const timeB = b.timestamp ? Date.parse(b.timestamp) : NaN;
  if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
    return timeB - timeA;
  }
  return b.id.localeCompare(a.id);
}

function countUnread(bucket: AccountNotifications | undefined): number {
  if (!bucket || bucket.items.length === 0) return 0;
  const readSet = new Set(bucket.readIds);
  let unread = 0;
  for (const item of bucket.items) {
    if (!readSet.has(item.id)) unread += 1;
  }
  return unread;
}

export function selectUnreadCount(account: string | null | undefined) {
  const key = resolveNotificationAccount(account);
  return (state: NotificationsStore): number =>
    countUnread(state.accounts[key]);
}

export const useNotificationsStore = create<NotificationsStore>()(
  persist(
    (set, get) => ({
      accounts: {},
      ingest: (account, incoming, options = {}) => {
        const key = resolveNotificationAccount(account);
        set((state) => {
          const prev = state.accounts[key] ?? {
            items: [],
            readIds: [],
            cursor: null,
          };

          const byId = new Map<string, Notification>();
          for (const item of prev.items) {
            byId.set(item.id, item);
          }
          for (const item of incoming) {
            if (!byId.has(item.id)) {
              byId.set(item.id, item);
            }
          }

          const merged = Array.from(byId.values())
            .sort(compareNewestFirst)
            .slice(0, NOTIFICATION_LIMIT);

          const retainedIds = new Set(merged.map((item) => item.id));
          const readSet = new Set(
            prev.readIds.filter((id) => retainedIds.has(id))
          );
          if (options.markRead) {
            for (const item of incoming) {
              if (retainedIds.has(item.id)) {
                readSet.add(item.id);
              }
            }
          }

          let nextCursor = prev.cursor;
          const considerCursor = (candidate: number | undefined) => {
            if (typeof candidate !== "number" || !Number.isFinite(candidate)) {
              return;
            }
            if (nextCursor === null || candidate > nextCursor) {
              nextCursor = candidate;
            }
          };

          considerCursor(options.cursor);
          for (const item of incoming) {
            considerCursor(item.ledger);
          }

          return {
            accounts: {
              ...state.accounts,
              [key]: {
                items: merged,
                readIds: Array.from(readSet),
                cursor: nextCursor,
              },
            },
          };
        });
      },
      markRead: (account, id) => {
        const key = resolveNotificationAccount(account);
        set((state) => {
          const prev = state.accounts[key];
          if (!prev || prev.readIds.includes(id)) return state;
          return {
            accounts: {
              ...state.accounts,
              [key]: {
                ...prev,
                readIds: [...prev.readIds, id],
              },
            },
          };
        });
      },
      markAllRead: (account) => {
        const key = resolveNotificationAccount(account);
        set((state) => {
          const prev = state.accounts[key];
          if (!prev) return state;
          const readSet = new Set(prev.readIds);
          for (const item of prev.items) {
            readSet.add(item.id);
          }
          return {
            accounts: {
              ...state.accounts,
              [key]: {
                ...prev,
                readIds: Array.from(readSet),
              },
            },
          };
        });
      },
      clear: (account) => {
        const key = resolveNotificationAccount(account);
        set((state) => {
          const prev = state.accounts[key];
          if (!prev) return state;
          return {
            accounts: {
              ...state.accounts,
              [key]: {
                items: [],
                readIds: [],
                cursor: prev.cursor,
              },
            },
          };
        });
      },
      unreadCount: (account) => {
        const key = resolveNotificationAccount(account);
        return countUnread(get().accounts[key]);
      },
    }),
    {
      name: NOTIFICATION_STORAGE_KEY,
      version: NOTIFICATION_STORAGE_VERSION,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        accounts: state.accounts,
      }),
    }
  )
);
