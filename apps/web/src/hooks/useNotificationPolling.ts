import { useEffect, useMemo, useRef } from "react";
import type { Notification, VaultEvent } from "@meridian/stellar-sdk-helpers";
import {
  api,
  ApiRequestError,
  type SerializedVaultEvent,
  type VaultEventsResponse,
} from "../lib/api";
import { useVaults } from "./useVaults";
import { useWalletStore } from "../store/wallet";
import {
  resolveNotificationAccount,
  useNotificationsStore,
} from "../store/notifications";

export const NOTIFICATION_POLL_INTERVAL_MS = 60_000;
export const NOTIFICATION_BACKOFF_INTERVAL_MS = 5 * 60_000;
export const NOTIFICATION_BACKOFF_FAILURE_THRESHOLD = 3;

type ClassifyEventFn =
  typeof import("@meridian/stellar-sdk-helpers").classifyEvent;

let classifyEventPromise: Promise<ClassifyEventFn> | null = null;

function loadClassifyEvent(): Promise<ClassifyEventFn> {
  if (!classifyEventPromise) {
    // Dynamic import keeps @meridian/stellar-sdk-helpers (and @stellar/stellar-sdk)
    // out of the initial web bundle.
    classifyEventPromise = import("@meridian/stellar-sdk-helpers").then(
      (mod) => mod.classifyEvent
    );
  }
  return classifyEventPromise;
}

function isNotFoundError(error: unknown): boolean {
  if (error instanceof ApiRequestError) {
    return error.context.status === 404;
  }
  if (typeof error === "object" && error !== null) {
    const candidate = error as {
      status?: unknown;
      context?: { status?: unknown };
    };
    return candidate.status === 404 || candidate.context?.status === 404;
  }
  return false;
}

function isDocumentHidden(): boolean {
  return document.visibilityState === "hidden";
}

function reviveVaultEvent(event: SerializedVaultEvent): VaultEvent {
  if (event.timestamp === undefined || event.timestamp === null) {
    const copy = { ...event };
    delete copy.timestamp;
    return copy as VaultEvent;
  }
  if (event.timestamp instanceof Date) {
    return event as VaultEvent;
  }
  const parsed = new Date(event.timestamp);
  if (Number.isNaN(parsed.getTime())) {
    const copy = { ...event };
    delete copy.timestamp;
    return copy as VaultEvent;
  }
  return { ...event, timestamp: parsed } as VaultEvent;
}

/**
 * Polls the vault events view every 60 seconds while the tab is visible and
 * feeds classified notifications into {@link useNotificationsStore}.
 *
 * - First run for an account has no cursor: fetches the newest page, marks
 *   those items read, and sets the cursor so old history is not surfaced as
 *   unread.
 * - Pauses when the document becomes hidden and polls once immediately on
 *   becoming visible again.
 * - Backs off to 5 minutes after 3 consecutive failures and restores the
 *   60-second cadence on the next success. Never surfaces toasts on failure.
 * - Skips a vault after it responds with 404 and stops polling completely once
 *   every vault has responded with 404 (indexer disabled).
 */
export function useNotificationPolling(): void {
  const { data: vaultsData } = useVaults();
  const { connected, publicKey: walletPublicKey } = useWalletStore();
  const publicKey = connected ? walletPublicKey : null;
  const accountKey = resolveNotificationAccount(publicKey);

  const vaultIdsKey = useMemo(
    () => (vaultsData?.vaults ?? []).map((v) => v.id).join("\0"),
    [vaultsData]
  );

  // Persists across account/vault changes within the session so a 404 from an
  // API without the indexer permanently disables polling.
  const unavailableRef = useRef(false);
  // Vaults that returned 404 are skipped on later polls; polling stops entirely
  // only once every vault has returned 404.
  const unavailableVaultsRef = useRef(new Set<string>());

  useEffect(() => {
    if (unavailableRef.current || !vaultIdsKey) return;

    const vaultIds = vaultIdsKey.split("\0");
    let cancelled = false;
    let inFlight = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let consecutiveFailures = 0;

    function clearTimer() {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
    }

    function scheduleNext() {
      if (cancelled || unavailableRef.current || isDocumentHidden()) {
        return;
      }
      clearTimer();
      const delay =
        consecutiveFailures >= NOTIFICATION_BACKOFF_FAILURE_THRESHOLD
          ? NOTIFICATION_BACKOFF_INTERVAL_MS
          : NOTIFICATION_POLL_INTERVAL_MS;
      timerId = setTimeout(() => {
        timerId = null;
        void poll();
      }, delay);
    }

    async function poll() {
      if (
        cancelled ||
        unavailableRef.current ||
        inFlight ||
        isDocumentHidden()
      ) {
        return;
      }
      inFlight = true;
      clearTimer();

      try {
        const storedCursor =
          useNotificationsStore.getState().accounts[accountKey]?.cursor ?? null;
        const isFirstRun = storedCursor === null;
        const fromLedger = storedCursor ?? undefined;

        const requests: Array<{
          vaultId: string;
          promise: Promise<VaultEventsResponse>;
        }> = [];

        for (const vaultId of vaultIds) {
          if (unavailableVaultsRef.current.has(vaultId)) continue;
          requests.push({
            vaultId,
            promise: api.getVaultEvents({
              vaultId,
              ...(fromLedger !== undefined ? { fromLedger } : {}),
            }),
          });
          if (publicKey !== null) {
            requests.push({
              vaultId,
              promise: api.getVaultEvents({
                vaultId,
                ...(fromLedger !== undefined ? { fromLedger } : {}),
                account: publicKey,
              }),
            });
          }
        }

        const results = await Promise.all(
          requests.map(async (req) => {
            try {
              return { vaultId: req.vaultId, response: await req.promise };
            } catch (error) {
              if (!isNotFoundError(error)) throw error;
              unavailableVaultsRef.current.add(req.vaultId);
              return { vaultId: req.vaultId, response: null };
            }
          })
        );
        if (cancelled) return;

        if (vaultIds.every((id) => unavailableVaultsRef.current.has(id))) {
          unavailableRef.current = true;
          clearTimer();
          return;
        }

        consecutiveFailures = 0;

        let maxLedger: number | undefined;
        const rawEntries: Array<{
          vaultId: string;
          event: SerializedVaultEvent;
        }> = [];

        for (const { vaultId, response } of results) {
          if (response === null) continue;
          if (
            typeof response.latestLedger === "number" &&
            Number.isFinite(response.latestLedger) &&
            (maxLedger === undefined || response.latestLedger > maxLedger)
          ) {
            maxLedger = response.latestLedger;
          }
          for (const event of response.events ?? []) {
            if (
              typeof event.ledgerSequence === "number" &&
              Number.isFinite(event.ledgerSequence) &&
              (maxLedger === undefined || event.ledgerSequence > maxLedger)
            ) {
              maxLedger = event.ledgerSequence;
            }
            rawEntries.push({ vaultId, event });
          }
        }

        const notifications: Notification[] = [];
        if (rawEntries.length > 0) {
          const classifyEvent = await loadClassifyEvent();
          if (cancelled) return;
          for (const { vaultId, event } of rawEntries) {
            const classified = classifyEvent(
              reviveVaultEvent(event),
              publicKey,
              vaultId
            );
            if (classified !== null) {
              notifications.push(classified);
            }
          }
        }

        const cursorFloor = maxLedger ?? (isFirstRun ? 0 : undefined);
        useNotificationsStore.getState().ingest(accountKey, notifications, {
          markRead: isFirstRun,
          ...(cursorFloor !== undefined ? { cursor: cursorFloor } : {}),
        });
      } catch (error) {
        if (cancelled) return;
        consecutiveFailures += 1;
      } finally {
        inFlight = false;
        if (!cancelled && !unavailableRef.current && !isDocumentHidden()) {
          scheduleNext();
        }
      }
    }

    function handleVisibilityChange() {
      if (isDocumentHidden()) {
        clearTimer();
      } else if (!unavailableRef.current) {
        void poll();
      }
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    if (!isDocumentHidden()) {
      void poll();
    }

    return () => {
      cancelled = true;
      clearTimer();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [vaultIdsKey, accountKey, publicKey]);
}
