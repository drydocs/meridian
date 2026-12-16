// Vault event indexer (#1571).
//
// History is read live from the RPC (getVaultEvents, getRpcAdminHistory) on
// every request today. A public RPC node keeps only a short window of events,
// so anything older than that window is unrecoverable, and every history read
// costs a round trip. This module stores the decoded VaultEvent union in the
// same Upstash Redis the position snapshots already use, so what the vault did
// becomes durable and replayable.
//
// Key layout, per network and vault:
//   meridian:events:<network>:<vault>              events, JSON member scored by ledger
//   meridian:events:<network>:<vault>:account:<a>  event ids of one caller, scored by ledger
//   meridian:events:cursor:<network>:<vault>       RPC paging cursor of the last stored page
//
// Stored events are public on-chain data, so they are never deleted. Writes are
// idempotent: an event id already stored is a no-op, which is what makes
// replaying a page after a crash safe. Only the VaultEvent union is indexed;
// token transfer events (which getVaultEvents never returns for a vault) are
// out of scope.

import { withRaceTimeout } from "@meridian/shared";
import { errorMessage, type KeeperLogger } from "./keeper-retry";
import {
  VAULT_EVENTS_DEFAULT_PAGE_SIZE,
  type GetVaultEventsOptions,
  type VaultEvent,
  type VaultEventsPage,
} from "./vault-events";

/**
 * Default per-run budget, kept safely under the 60s serverless cap like the
 * snapshot keeper's, so a run can save its cursor instead of being killed
 * mid-page.
 */
export const EVENT_INDEX_RUN_DEADLINE_MS = 45_000;
/** Hard page cap so a misbehaving RPC cursor cannot loop forever in one run. */
export const EVENT_INDEX_MAX_PAGES_PER_RUN = 500;

/**
 * Persistence for the event index. One sorted set holds a vault's events
 * (member: event JSON, score: ledger sequence), one sorted set per caller
 * holds that caller's event ids, and one string holds the paging cursor.
 */
export interface EventIndexStore {
  /**
   * Stores `event` under `key`, scored by `ledger`. Storing an event whose id
   * already exists is a no-op. Returns true when it was newly stored.
   */
  addEvent(key: string, event: VaultEvent, ledger: number): Promise<boolean>;
  /** Adds one event id to a caller's set, scored by ledger. Idempotent. */
  addAccountEvent(key: string, eventId: string, ledger: number): Promise<void>;
  /** Stored events in ascending ledger order, optionally bounded. */
  rangeEvents(
    key: string,
    options?: { fromLedger?: number; toLedger?: number; limit?: number }
  ): Promise<VaultEvent[]>;
  countEvents(key: string): Promise<number>;
  /** A caller's event ids, oldest first. */
  listAccountEventIds(key: string, limit?: number): Promise<string[]>;
  getCursor(key: string): Promise<string | null>;
  setCursor(key: string, cursor: string): Promise<void>;
}

export function eventIndexKey(network: string, vault: string): string {
  return ["meridian", "events", network, vault].join(":");
}

export function accountEventIndexKey(
  network: string,
  vault: string,
  account: string
): string {
  return `${eventIndexKey(network, vault)}:account:${account}`;
}

export function eventCursorKey(network: string, vault: string): string {
  return ["meridian", "events", "cursor", network, vault].join(":");
}

/** The caller an event belongs to, or null for events that have no caller. */
export function eventCaller(event: VaultEvent): string | null {
  return "caller" in event ? event.caller : null;
}

/**
 * Parses MERIDIAN_EVENT_INDEX_START_LEDGER. Returns null when unset or not a
 * positive safe integer, so the first run falls back to the chain tip.
 */
export function parseEventIndexStartLedger(
  raw: string | undefined
): number | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * Canonical JSON for a stored event. Decoding is deterministic, so replaying
 * the same on-chain event serializes to the same member and the sorted-set
 * write collapses to a no-op. BigInts (possible inside `unknown` raw XDR) are
 * stringified rather than throwing.
 */
function serializeEvent(event: VaultEvent): string {
  return JSON.stringify(event, (_key, value) =>
    typeof value === "bigint" ? value.toString() : value
  );
}

function parseEvent(raw: unknown): VaultEvent | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(raw, (key, value) => {
      if (key === "timestamp" && typeof value === "string") {
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? value : date;
      }
      return value;
    });
    if (typeof parsed !== "object" || parsed === null) return null;
    const candidate = parsed as Partial<VaultEvent>;
    return typeof candidate.id === "string" &&
      typeof candidate.ledgerSequence === "number"
      ? (parsed as VaultEvent)
      : null;
  } catch {
    return null;
  }
}

export interface EventIndexRunResult {
  network: string;
  vault: string;
  /** Cursor the run started from; null for a backfill from `startLedger`. */
  startCursor: string | null;
  /** Cursor after the last stored page: where the next run resumes. */
  cursor: string | null;
  pages: number;
  fetched: number;
  stored: number;
  /** Events already in the store (a replay), so a second run reports skips. */
  skipped: number;
  /** Ledger of the last event this run handled, for lag reporting. */
  lastLedger: number | null;
  /** True when the RPC has more pages than this run stored. */
  hasMore: boolean;
  /** True when the run stopped because its deadline passed. */
  deadlineReached: boolean;
  failures: string[];
}

/**
 * Pages decoded vault events from the stored cursor (or `startLedger` on the
 * first run) up to the RPC's latest ledger, in `pageSize` pages, and saves the
 * cursor after each stored page. A replayed event id is a no-op, so an
 * overlapping or repeated run stores the same data. The run stops starting
 * pages once `deadlineAt` passes and no page may run past it.
 */
export async function runEventIndexer(options: {
  store: EventIndexStore;
  network: string;
  vault: string;
  /** Fetches one page of decoded vault events. */
  fetchPage: (request: GetVaultEventsOptions) => Promise<VaultEventsPage>;
  /** Latest ledger the RPC can serve, used to bound the run. */
  getLatestLedger: () => Promise<number>;
  logger: KeeperLogger;
  /** Ledger a backfill starts from when there is no stored cursor. */
  startLedger?: number | null;
  pageSize?: number;
  /** Epoch-ms after which no new page is started. Defaults to the run budget. */
  deadlineAt?: number;
  maxPages?: number;
  /** Clock for the deadline, injectable for tests. Defaults to Date.now. */
  clock?: () => number;
}): Promise<EventIndexRunResult> {
  const { store, network, vault, fetchPage, getLatestLedger, logger } = options;
  const clock = options.clock ?? Date.now;
  const deadlineAt =
    options.deadlineAt ?? clock() + EVENT_INDEX_RUN_DEADLINE_MS;
  const pageSize = options.pageSize ?? VAULT_EVENTS_DEFAULT_PAGE_SIZE;
  const maxPages = options.maxPages ?? EVENT_INDEX_MAX_PAGES_PER_RUN;
  const eventsKey = eventIndexKey(network, vault);
  const cursorKey = eventCursorKey(network, vault);

  const startCursor = await store.getCursor(cursorKey);
  const result: EventIndexRunResult = {
    network,
    vault,
    startCursor,
    cursor: startCursor,
    pages: 0,
    fetched: 0,
    stored: 0,
    skipped: 0,
    lastLedger: null,
    hasMore: false,
    deadlineReached: false,
    failures: [],
  };

  let latestLedger: number;
  try {
    latestLedger = await getLatestLedger();
  } catch (err) {
    result.failures.push(errorMessage(err));
    return result;
  }

  let cursor = startCursor;
  /** A next page the run did not get to, so hasMore can report it. */
  let pendingCursor: string | null = null;

  while (result.pages < maxPages) {
    const remaining = deadlineAt - clock();
    if (remaining <= 0) {
      result.deadlineReached = true;
      break;
    }

    const request: GetVaultEventsOptions = cursor
      ? { cursor, pageSize }
      : {
          startLedger: options.startLedger ?? latestLedger,
          endLedger: latestLedger,
          pageSize,
        };

    let page: VaultEventsPage;
    try {
      page = await withRaceTimeout(
        () => fetchPage(request),
        remaining,
        "vault event page"
      );
    } catch (err) {
      if (clock() >= deadlineAt) {
        result.deadlineReached = true;
      } else {
        result.failures.push(errorMessage(err));
        logger.warn("[event-indexer] page failed", {
          error: errorMessage(err),
        });
      }
      break;
    }

    result.pages += 1;
    result.fetched += page.events.length;

    // Store the page before advancing the cursor. A store failure leaves the
    // cursor on the previous page, and the replay of this page is a no-op
    // for everything that did get stored.
    let storeError: unknown = null;
    for (const event of page.events) {
      try {
        const added = await store.addEvent(
          eventsKey,
          event,
          event.ledgerSequence
        );
        const caller = eventCaller(event);
        if (caller) {
          await store.addAccountEvent(
            accountEventIndexKey(network, vault, caller),
            event.id,
            event.ledgerSequence
          );
        }
        if (added) result.stored += 1;
        else result.skipped += 1;
        result.lastLedger = event.ledgerSequence;
      } catch (err) {
        storeError = err;
        break;
      }
    }
    if (storeError) {
      result.failures.push(errorMessage(storeError));
      logger.warn("[event-indexer] could not store page", {
        error: errorMessage(storeError),
      });
      break;
    }

    pendingCursor = page.nextCursor ?? null;
    if (pendingCursor) {
      try {
        await store.setCursor(cursorKey, pendingCursor);
      } catch (err) {
        result.failures.push(errorMessage(err));
        logger.warn("[event-indexer] could not save cursor", {
          error: errorMessage(err),
        });
        break;
      }
      cursor = pendingCursor;
      result.cursor = cursor;
    }

    const lastEventLedger = page.events[page.events.length - 1]?.ledgerSequence;
    // A short or empty page past the cursor means the RPC has nothing newer;
    // stop rather than scanning empty pages towards the chain tip.
    if (!pendingCursor || page.events.length === 0) {
      pendingCursor = null;
      break;
    }
    if (lastEventLedger !== undefined && lastEventLedger >= latestLedger) {
      pendingCursor = null;
      break;
    }
  }

  result.hasMore =
    pendingCursor !== null &&
    (result.deadlineReached || result.pages >= maxPages);
  return result;
}

/** Per-process store, for tests and local dev. Shares nothing across invocations. */
export function createInMemoryEventIndexStore(): EventIndexStore {
  const events = new Map<
    string,
    Map<string, { event: VaultEvent; ledger: number }>
  >();
  const accounts = new Map<string, Map<string, number>>();
  const cursors = new Map<string, string>();

  const orderedEvents = (key: string) =>
    [...(events.get(key) ?? new Map())].sort(
      (a, b) => a[1].ledger - b[1].ledger || a[0].localeCompare(b[0])
    );

  return {
    async addEvent(key, event, ledger) {
      const series = events.get(key) ?? new Map();
      if (series.has(event.id)) return false;
      series.set(event.id, { event, ledger });
      events.set(key, series);
      return true;
    },
    async addAccountEvent(key, eventId, ledger) {
      const set = accounts.get(key) ?? new Map<string, number>();
      set.set(eventId, ledger);
      accounts.set(key, set);
    },
    async rangeEvents(key, options = {}) {
      const from = options.fromLedger ?? Number.MIN_SAFE_INTEGER;
      const to = options.toLedger ?? Number.MAX_SAFE_INTEGER;
      const list = orderedEvents(key)
        .filter(([, entry]) => entry.ledger >= from && entry.ledger <= to)
        .map(([, entry]) => entry.event);
      return options.limit === undefined ? list : list.slice(0, options.limit);
    },
    async countEvents(key) {
      return (events.get(key) ?? new Map()).size;
    },
    async listAccountEventIds(key, limit) {
      const list = [...(accounts.get(key) ?? new Map())]
        .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
        .map(([eventId]) => eventId);
      return limit === undefined ? list : list.slice(0, limit);
    },
    async getCursor(key) {
      return cursors.get(key) ?? null;
    },
    async setCursor(key, cursor) {
      cursors.set(key, cursor);
    },
  };
}

/**
 * Upstash Redis store over the REST API (plain `fetch`, like
 * position-snapshots.ts). Events are a sorted set scored by ledger sequence,
 * so a range query is a score range, and the cursor is a plain string key.
 */
export function createUpstashEventIndexStore(options: {
  url: string;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): EventIndexStore {
  const url = options.url.replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5_000;

  async function command(args: (string | number)[]): Promise<unknown> {
    const response = await withRaceTimeout(
      () =>
        fetchImpl(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${options.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(args),
          signal: AbortSignal.timeout(timeoutMs),
        }),
      timeoutMs,
      "Upstash Redis"
    );
    if (!response.ok) {
      throw new Error(
        `Upstash Redis request failed with HTTP ${response.status}`
      );
    }
    const body = (await response.json()) as {
      result?: unknown;
      error?: string;
    };
    if (body.error) throw new Error(`Upstash Redis error: ${body.error}`);
    return body.result ?? null;
  }

  return {
    async addEvent(key, event, ledger) {
      // NX makes a replayed member a no-op instead of a score rewrite.
      const added = await command([
        "ZADD",
        key,
        "NX",
        ledger,
        serializeEvent(event),
      ]);
      return added === 1;
    },
    async addAccountEvent(key, eventId, ledger) {
      await command(["ZADD", key, ledger, eventId]);
    },
    async rangeEvents(key, range = {}) {
      const args: (string | number)[] = [
        "ZRANGEBYSCORE",
        key,
        range.fromLedger ?? "-inf",
        range.toLedger ?? "+inf",
      ];
      if (range.limit !== undefined) args.push("LIMIT", 0, range.limit);
      const result = await command(args);
      return Array.isArray(result)
        ? result
            .map(parseEvent)
            .filter((event): event is VaultEvent => event !== null)
        : [];
    },
    async countEvents(key) {
      const result = await command(["ZCARD", key]);
      return typeof result === "number" ? result : 0;
    },
    async listAccountEventIds(key, limit) {
      const result = await command([
        "ZRANGE",
        key,
        0,
        limit === undefined ? -1 : limit - 1,
      ]);
      return Array.isArray(result)
        ? result.filter(
            (member): member is string => typeof member === "string"
          )
        : [];
    },
    async getCursor(key) {
      const result = await command(["GET", key]);
      return typeof result === "string" ? result : null;
    },
    async setCursor(key, cursor) {
      await command(["SET", key, cursor]);
    },
  };
}

/**
 * Picks the event index store from the environment, matching the snapshot
 * store's support for Vercel's store-prefixed Upstash names. Without Upstash
 * it falls back to a per-process in-memory store, which is fine locally but
 * records nothing durable on serverless, so it warns on a deployed
 * environment.
 */
export function loadEventIndexStore(
  env: Record<string, string | undefined>,
  options: {
    logger: KeeperLogger;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  }
): EventIndexStore {
  const url = (
    env.UPSTASH_REDIS_REST_URL ?? env.UPSTASH_REDIS_REST_KV_REST_API_URL
  )?.trim();
  const token = (
    env.UPSTASH_REDIS_REST_TOKEN ?? env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN
  )?.trim();
  if (url && token) {
    return createUpstashEventIndexStore({
      url,
      token,
      ...(options.fetchImpl && { fetchImpl: options.fetchImpl }),
      ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }),
    });
  }
  const message =
    "[event-indexer] no shared event index store configured; indexed events will not persist across invocations";
  if (env.VERCEL_ENV) {
    options.logger.warn(message, { store: "in-memory", env: env.VERCEL_ENV });
  } else {
    options.logger.info(message, { store: "in-memory" });
  }
  return createInMemoryEventIndexStore();
}
