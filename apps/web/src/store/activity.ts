import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

export type ActivityStatus = "pending" | "submitted" | "confirmed" | "failed";
export type ActivityAction = "deposit" | "withdraw";

export const STALE_PENDING_MS = 10 * 60 * 1000;
export const DEFAULT_STALE_PENDING_ERROR =
  "Transaction did not finish signing.";

export interface LocalActivity {
  id: string;
  action: ActivityAction;
  amount: string;
  asset: string;
  vaultId: string;
  publicKey: string;
  vaultName?: string;
  timestamp: string;
  transactionHash?: string;
  status: ActivityStatus;
  error?: string;
}

export function reconcileStalePendingList(
  activities: LocalActivity[],
  now = Date.now(),
  errorMessage = DEFAULT_STALE_PENDING_ERROR
): { activities: LocalActivity[]; changed: boolean } {
  let changed = false;
  const next = activities.map((item) => {
    if (item.status !== "pending" || item.transactionHash) {
      return item;
    }
    const createdAt = Date.parse(item.timestamp);
    if (!Number.isFinite(createdAt) || now - createdAt <= STALE_PENDING_MS) {
      return item;
    }
    changed = true;
    return {
      ...item,
      status: "failed" as const,
      error: item.error ?? errorMessage,
    };
  });
  return { activities: changed ? next : activities, changed };
}

interface ActivityStore {
  activities: LocalActivity[];
  latestReceipt: LocalActivity | null;
  addPending: (
    activity: Omit<LocalActivity, "id" | "timestamp" | "status">
  ) => string;
  updateActivity: (id: string, patch: Partial<LocalActivity>) => void;
  reconcileStalePending: (now?: number, errorMessage?: string) => void;
  dismissReceipt: () => void;
}

export const ACTIVITY_LIMIT = 20;

export const useActivityStore = create<ActivityStore>()(
  persist(
    (set) => ({
      activities: [],
      latestReceipt: null,
      addPending: (activity) => {
        const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const entry: LocalActivity = {
          ...activity,
          id,
          timestamp: new Date().toISOString(),
          status: "pending",
        };
        set((state) => ({
          activities: [entry, ...state.activities].slice(0, ACTIVITY_LIMIT),
          latestReceipt: entry,
        }));
        return id;
      },
      updateActivity: (id, patch) =>
        set((state) => {
          const activities = state.activities.map((item) =>
            item.id === id ? { ...item, ...patch } : item
          );
          const updated = activities.find((item) => item.id === id);
          return {
            activities,
            latestReceipt:
              state.latestReceipt?.id === id
                ? (updated ?? state.latestReceipt)
                : state.latestReceipt,
          };
        }),
      reconcileStalePending: (
        now = Date.now(),
        errorMessage = DEFAULT_STALE_PENDING_ERROR
      ) =>
        set((state) => {
          const { activities, changed } = reconcileStalePendingList(
            state.activities,
            now,
            errorMessage
          );
          if (!changed) return state;
          const updatedReceipt = state.latestReceipt
            ? (activities.find((item) => item.id === state.latestReceipt?.id) ??
              state.latestReceipt)
            : null;
          return {
            activities,
            latestReceipt: updatedReceipt,
          };
        }),
      dismissReceipt: () => set({ latestReceipt: null }),
    }),
    {
      name: "meridian-local-activity",
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        activities: state.activities,
        latestReceipt: state.latestReceipt,
      }),
      onRehydrateStorage: () => (state) => {
        state?.reconcileStalePending();
      },
    }
  )
);
