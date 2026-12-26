import { useContext, useEffect, useRef } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "../lib/api";
import { useActivityStore } from "../store/activity";
import { useWalletStore } from "../store/wallet";

export const RECONCILE_INTERVAL_MS = 5_000;
export const RECONCILE_MAX_DURATION_MS = 5 * 60 * 1000;

interface ActivePoll {
  timer: ReturnType<typeof setInterval>;
  startedAt: number;
  inFlight: boolean;
}

/**
 * Polls `/api/v1/tx/:hash` for any `pending` or `submitted` activity belonging
 * to the connected wallet that has a transaction hash. Reconciles stale
 * hash-less `pending` entries on mount / wallet change.
 */
export function useActivityReconciler(): void {
  const { t } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  const publicKey = useWalletStore((state) => state.publicKey);
  const activities = useActivityStore((state) => state.activities);
  const updateActivity = useActivityStore((state) => state.updateActivity);
  const reconcileStalePending = useActivityStore(
    (state) => state.reconcileStalePending
  );

  const pollsRef = useRef<Map<string, ActivePoll>>(new Map());
  const timedOutIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    reconcileStalePending(Date.now(), t("activity.didNotFinish"));
  }, [publicKey, reconcileStalePending, t]);

  useEffect(() => {
    const polls = pollsRef.current;
    const timedOutIds = timedOutIdsRef.current;

    const candidates = publicKey
      ? activities.filter(
          (item) =>
            item.publicKey === publicKey &&
            (item.status === "pending" || item.status === "submitted") &&
            Boolean(item.transactionHash) &&
            !timedOutIds.has(item.id)
        )
      : [];

    const activeIds = new Set(candidates.map((item) => item.id));

    // Stop polling items that resolved, changed wallet, or left the list.
    for (const [id, poll] of polls.entries()) {
      if (!activeIds.has(id)) {
        clearInterval(poll.timer);
        polls.delete(id);
      }
    }

    for (const item of candidates) {
      if (polls.has(item.id) || !item.transactionHash) continue;

      const activityId = item.id;
      const hash = item.transactionHash;
      const ownerKey = item.publicKey;
      const startedAt = Date.now();

      const stopPoll = () => {
        const active = polls.get(activityId);
        if (active) {
          clearInterval(active.timer);
          polls.delete(activityId);
        }
      };

      const checkOnce = async () => {
        const active = polls.get(activityId);
        if (!active || active.inFlight) return;
        active.inFlight = true;
        try {
          const res = await api.getTxStatus(hash);
          if (!polls.has(activityId)) return;

          if (res.status === "SUCCESS") {
            stopPoll();
            updateActivity(activityId, {
              status: "confirmed",
              error: undefined,
            });
            queryClient?.invalidateQueries({ queryKey: ["vaults"] });
            queryClient?.invalidateQueries({
              queryKey: ["positions", ownerKey],
            });
            return;
          }

          if (res.status === "FAILED") {
            stopPoll();
            updateActivity(activityId, {
              status: "failed",
            });
            return;
          }
        } catch {
          // Transient RPC/network errors do not abort reconciliation.
        } finally {
          const stillActive = polls.get(activityId);
          if (stillActive) stillActive.inFlight = false;
        }

        if (Date.now() - startedAt >= RECONCILE_MAX_DURATION_MS) {
          stopPoll();
          timedOutIds.add(activityId);
          updateActivity(activityId, {
            error: t("errors.transactionOutcomeUnknown", { hash }),
          });
        }
      };

      const timer = setInterval(() => {
        void checkOnce();
      }, RECONCILE_INTERVAL_MS);

      polls.set(activityId, { timer, startedAt, inFlight: false });
    }
  }, [activities, publicKey, queryClient, t, updateActivity]);

  useEffect(() => {
    const polls = pollsRef.current;
    return () => {
      for (const poll of polls.values()) {
        clearInterval(poll.timer);
      }
      polls.clear();
    };
  }, []);
}
