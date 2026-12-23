// Stored, queryable vault event indexer.
//
// Reads decoded VaultEvent pages from Soroban RPC via `getVaultEvents` and
// persists them in Upstash Redis (or an in-memory store for tests/local dev)
// so history queries are no longer bounded by the RPC node's short retention
// window. Stored events are public on-chain data and are never deleted.

import { rpc } from "@stellar/stellar-sdk";
import { withRaceTimeout } from "@meridian/shared";
import { errorMessage, type KeeperLogger } from "./keeper-retry";
import { toBigInt } from "./internal";
import { createPooledRpcServer } from "./rpc-pool";
import { simulateView } from "./tx";
import type { StellarNetwork } from "./types";
import {
  getVaultEvents,
  VAULT_EVENTS_DEFAULT_PAGE_SIZE,
  VAULT_EVENTS_MAX_LEDGER_RANGE,
  type GetVaultEventsOptions,
  type VaultEvent,
  type VaultEventsPage,
} from "./vault-events";

export const EVENT_INDEX_RUN_DEADLINE_MS = 45_000;
export const EVENT_INDEX_MAX_HEALTHY_LAG_LEDGERS = 720;
export const EVENT_INDEX_START_LEDGER_ENV = "MERIDIAN_EVENT_INDEX_START_LEDGER";

export const INDEXED_VAULT_EVENT_TYPES = [
  "deposit",
  "withdraw",
  "performance_fee",
  "paused",
  "admin_transfer",
  "admin_accept",
  "adapter_changed",
  "migration_started",
  "migration_completed",
  "rescue",
  "cap_changed",
  "migration_cancelled",
] as const;

export type IndexedVaultEvent = Exclude<VaultEvent, { type: "unknown" }>;
export type IndexedVaultEventType = (typeof INDEXED_VAULT_EVENT_TYPES)[number];

export function isIndexedVaultEventType(
  value: unknown
): value is IndexedVaultEventType {
  return (
    typeof value === "string" &&
    (INDEXED_VAULT_EVENT_TYPES as readonly string[]).includes(value)
  );
}

export interface EventIndexCursor {
  ledger: number;
  rpcCursor?: string;
}

/** An event's position in the newest-first ordering, used as a page cursor. */
export interface EventIndexPosition {
  ledgerSequence: number;
  id: string;
}

export interface EventIndexStore {
  /**
   * Stores a decoded vault event in the vault sorted set (scored by ledger
   * sequence) and, when the event has a `caller`, stores its id in the
   * per-account sorted set. Writing an event whose id already exists is a
   * no-op. Returns true when newly inserted.
   */
  putEvent(
    network: string,
    vault: string,
    event: IndexedVaultEvent
  ): Promise<boolean>;
  /**
   * Returns stored events for `vault`, ordered newest first, optionally
   * filtered by `account` and/or `type`. When `limit` is set, at most `limit`
   * events are returned. When `before` is set, only events strictly older
   * than that ordering position are returned, so passing the last event of a
   * page as `before` yields the next page.
   */
  listEvents(
    network: string,
    vault: string,
    options?: {
      account?: string;
      type?: IndexedVaultEventType;
      limit?: number;
      before?: EventIndexPosition;
    }
  ): Promise<IndexedVaultEvent[]>;
  getCursor(network: string, vault: string): Promise<EventIndexCursor | null>;
  setCursor(
    network: string,
    vault: string,
    cursor: EventIndexCursor
  ): Promise<void>;
}

export interface InMemoryEventIndexStore extends EventIndexStore {
  /** Deterministic JSON snapshot of the entire store for idempotency tests. */
  serialize(): string;
  /** Removes a stored event by id (for reconciliation mismatch tests). */
  deleteEvent(network: string, vault: string, eventId: string): boolean;
}

export function vaultEventsKey(network: string, vault: string): string {
  return ["meridian", "events", network, vault].join(":");
}

export function accountVaultEventsKey(
  network: string,
  vault: string,
  address: string
): string {
  return ["meridian", "events", network, vault, "account", address].join(":");
}

export function eventIndexCursorKey(network: string, vault: string): string {
  return ["meridian", "events", "cursor", network, vault].join(":");
}

export class StartLedgerOutOfWindowError extends Error {
  readonly code = "START_LEDGER_OUT_OF_WINDOW";
  readonly startLedger: number;
  readonly oldestLedger: number;

  constructor(startLedger: number, oldestLedger: number) {
    super(
      `Start ledger ${startLedger} is older than the RPC retention window; oldest available ledger is ${oldestLedger}`
    );
    this.name = "StartLedgerOutOfWindowError";
    this.startLedger = startLedger;
    this.oldestLedger = oldestLedger;
  }
}

export function parseEventIndexStartLedger(
  env: Record<string, string | undefined>
): number | undefined {
  const raw = env[EVENT_INDEX_START_LEDGER_ENV]?.trim();
  if (!raw) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new Error(
      `${EVENT_INDEX_START_LEDGER_ENV} must be a positive integer`
    );
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(
      `${EVENT_INDEX_START_LEDGER_ENV} must be a positive integer`
    );
  }
  return parsed;
}

function eventCaller(event: IndexedVaultEvent): string | undefined {
  return "caller" in event ? event.caller : undefined;
}

function serializeEvent(event: IndexedVaultEvent): string {
  const payload = {
    ...event,
    ...(event.timestamp !== undefined
      ? { timestamp: event.timestamp.toISOString() }
      : {}),
  };
  return JSON.stringify(payload);
}

function deserializeEvent(raw: unknown): IndexedVaultEvent | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof parsed.id !== "string" ||
      typeof parsed.ledgerSequence !== "number" ||
      typeof parsed.transactionHash !== "string" ||
      !isIndexedVaultEventType(parsed.type)
    ) {
      return null;
    }
    const base = { ...parsed } as Record<string, unknown>;
    if (typeof parsed.timestamp === "string") {
      base.timestamp = new Date(parsed.timestamp);
    } else {
      delete base.timestamp;
    }
    return base as unknown as IndexedVaultEvent;
  } catch {
    return null;
  }
}

function parseCursor(raw: unknown): EventIndexCursor | null {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 1) {
    return { ledger: raw };
  }
  if (typeof raw !== "string" || raw.trim() === "") return null;
  if (/^\d+$/.test(raw.trim())) {
    const ledger = Number(raw.trim());
    return Number.isSafeInteger(ledger) && ledger >= 1 ? { ledger } : null;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof parsed.ledger === "number" &&
      Number.isSafeInteger(parsed.ledger) &&
      parsed.ledger >= 1
    ) {
      return {
        ledger: parsed.ledger,
        ...(typeof parsed.rpcCursor === "string" && parsed.rpcCursor.length > 0
          ? { rpcCursor: parsed.rpcCursor }
          : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function compareEventsNewestFirst(
  a: IndexedVaultEvent,
  b: IndexedVaultEvent
): number {
  if (b.ledgerSequence !== a.ledgerSequence) {
    return b.ledgerSequence - a.ledgerSequence;
  }
  return b.id.localeCompare(a.id);
}

/** True when `event` sorts strictly after `position` in newest-first order. */
function isEventOlderThanPosition(
  event: IndexedVaultEvent,
  position: EventIndexPosition
): boolean {
  if (event.ledgerSequence !== position.ledgerSequence) {
    return event.ledgerSequence < position.ledgerSequence;
  }
  return event.id.localeCompare(position.id) < 0;
}

/** Per-process store for tests and local dev. */
export function createInMemoryEventIndexStore(): InMemoryEventIndexStore {
  const vaultSets = new Map<
    string,
    Map<string, { score: number; raw: string }>
  >();
  const accountSets = new Map<string, Map<string, number>>();
  const cursors = new Map<string, string>();

  return {
    async putEvent(network, vault, event) {
      const vKey = vaultEventsKey(network, vault);
      const vaultMap =
        vaultSets.get(vKey) ??
        new Map<string, { score: number; raw: string }>();
      if (vaultMap.has(event.id)) {
        return false;
      }
      vaultMap.set(event.id, {
        score: event.ledgerSequence,
        raw: serializeEvent(event),
      });
      vaultSets.set(vKey, vaultMap);

      const caller = eventCaller(event);
      if (caller) {
        const aKey = accountVaultEventsKey(network, vault, caller);
        const acctMap = accountSets.get(aKey) ?? new Map<string, number>();
        if (!acctMap.has(event.id)) {
          acctMap.set(event.id, event.ledgerSequence);
          accountSets.set(aKey, acctMap);
        }
      }
      return true;
    },

    async listEvents(network, vault, options = {}) {
      const vKey = vaultEventsKey(network, vault);
      const vaultMap = vaultSets.get(vKey);
      if (!vaultMap || vaultMap.size === 0) return [];

      let allowedIds: Set<string> | null = null;
      if (options.account) {
        const aKey = accountVaultEventsKey(network, vault, options.account);
        const acctMap = accountSets.get(aKey);
        if (!acctMap || acctMap.size === 0) return [];
        allowedIds = new Set(acctMap.keys());
      }

      const events: IndexedVaultEvent[] = [];
      for (const [id, entry] of vaultMap.entries()) {
        if (allowedIds && !allowedIds.has(id)) continue;
        const decoded = deserializeEvent(entry.raw);
        if (!decoded) continue;
        if (options.type && decoded.type !== options.type) continue;
        if (
          options.before &&
          !isEventOlderThanPosition(decoded, options.before)
        )
          continue;
        events.push(decoded);
      }
      events.sort(compareEventsNewestFirst);
      return options.limit === undefined
        ? events
        : events.slice(0, options.limit);
    },

    async getCursor(network, vault) {
      return parseCursor(cursors.get(eventIndexCursorKey(network, vault)));
    },

    async setCursor(network, vault, cursor) {
      cursors.set(eventIndexCursorKey(network, vault), JSON.stringify(cursor));
    },

    serialize() {
      const sortRecord = <T>(entries: [string, T][]): Record<string, T> =>
        Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b)));

      const serializedVaults = sortRecord(
        [...vaultSets.entries()].map(([key, map]) => [
          key,
          sortRecord([...map.entries()]),
        ])
      );
      const serializedAccounts = sortRecord(
        [...accountSets.entries()].map(([key, map]) => [
          key,
          sortRecord([...map.entries()]),
        ])
      );
      const serializedCursors = sortRecord([...cursors.entries()]);
      return JSON.stringify({
        vaults: serializedVaults,
        accounts: serializedAccounts,
        cursors: serializedCursors,
      });
    },

    deleteEvent(network, vault, eventId) {
      const vKey = vaultEventsKey(network, vault);
      const vaultMap = vaultSets.get(vKey);
      if (!vaultMap) return false;
      const entry = vaultMap.get(eventId);
      if (!entry) return false;
      const decoded = deserializeEvent(entry.raw);
      vaultMap.delete(eventId);
      if (decoded) {
        const caller = eventCaller(decoded);
        if (caller) {
          accountSets
            .get(accountVaultEventsKey(network, vault, caller))
            ?.delete(eventId);
        }
      }
      return true;
    },
  };
}

const UPSTASH_UNBOUNDED_BATCH_SIZE = 500;
const UPSTASH_MIN_PAGE_BATCH_SIZE = 20;

/**
 * Upstash Redis store over the REST API, following position-snapshots.ts.
 * Uses ZADD NX so writing an event that already exists is a no-op, and never
 * deletes or expires stored events.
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
    async putEvent(network, vault, event) {
      const vKey = vaultEventsKey(network, vault);
      const added = await command([
        "ZADD",
        vKey,
        "NX",
        event.ledgerSequence,
        serializeEvent(event),
      ]);
      const caller = eventCaller(event);
      if (caller) {
        await command([
          "ZADD",
          accountVaultEventsKey(network, vault, caller),
          "NX",
          event.ledgerSequence,
          event.id,
        ]);
      }
      return added === 1;
    },

    async listEvents(network, vault, options = {}) {
      const vKey = vaultEventsKey(network, vault);
      const { account, type, limit, before } = options;
      if (limit !== undefined && limit < 1) return [];

      let allowedIds: Set<string> | null = null;
      if (account) {
        const aKey = accountVaultEventsKey(network, vault, account);
        const ids = await command(["ZREVRANGE", aKey, 0, -1]);
        if (!Array.isArray(ids)) return [];
        allowedIds = new Set(
          ids.filter((id): id is string => typeof id === "string")
        );
        if (allowedIds.size === 0) return [];
      }

      // Pages walk the vault set by score (ledger sequence) from the newest
      // end, inclusive of `before.ledgerSequence` so that a ledger split across
      // a page boundary is never skipped. Redis orders members that share a
      // score by their raw bytes rather than by id, so the loop keeps reading
      // until no unread event can rank above the page cut.
      const batchSize =
        limit === undefined
          ? UPSTASH_UNBOUNDED_BATCH_SIZE
          : Math.max(limit + 1, UPSTASH_MIN_PAGE_BATCH_SIZE);
      const upper = before ? before.ledgerSequence : "+inf";
      const events: IndexedVaultEvent[] = [];
      let offset = 0;

      while (true) {
        const raw = await command([
          "ZREVRANGEBYSCORE",
          vKey,
          upper,
          "-inf",
          "WITHSCORES",
          "LIMIT",
          offset,
          batchSize,
        ]);
        if (!Array.isArray(raw) || raw.length < 2) break;

        const count = Math.floor(raw.length / 2);
        offset += count;
        let lowestScore = Number.POSITIVE_INFINITY;
        for (let i = 0; i + 1 < raw.length; i += 2) {
          const score = Number(raw[i + 1]);
          if (Number.isFinite(score) && score < lowestScore) {
            lowestScore = score;
          }
          const decoded = deserializeEvent(raw[i]);
          if (!decoded) continue;
          if (before && !isEventOlderThanPosition(decoded, before)) continue;
          if (allowedIds && !allowedIds.has(decoded.id)) continue;
          if (type && decoded.type !== type) continue;
          events.push(decoded);
        }

        if (count < batchSize) break;
        if (limit !== undefined) {
          events.sort(compareEventsNewestFirst);
          // Every unread event has a score at or below `lowestScore`, so once
          // the (limit + 1)th event sits above that score the page is final.
          if (
            events.length > limit &&
            events[limit]!.ledgerSequence > lowestScore
          ) {
            break;
          }
        }
      }

      events.sort(compareEventsNewestFirst);
      return limit === undefined ? events : events.slice(0, limit);
    },

    async getCursor(network, vault) {
      const raw = await command(["GET", eventIndexCursorKey(network, vault)]);
      return parseCursor(raw);
    },

    async setCursor(network, vault, cursor) {
      await command([
        "SET",
        eventIndexCursorKey(network, vault),
        JSON.stringify(cursor),
      ]);
    },
  };
}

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

export interface RpcLedgerWindow {
  oldestLedger: number;
  latestLedger: number;
}

export async function fetchRpcLedgerWindow(
  rpcUrl: string
): Promise<RpcLedgerWindow> {
  const server = new rpc.Server(rpcUrl);
  const health = await server.getHealth();
  if (
    typeof health.oldestLedger !== "number" ||
    typeof health.latestLedger !== "number"
  ) {
    throw new Error("Soroban RPC getHealth did not return ledger bounds");
  }
  return {
    oldestLedger: health.oldestLedger,
    latestLedger: health.latestLedger,
  };
}

export async function fetchVaultTotalAssets(
  network: StellarNetwork,
  vaultContractId: string
): Promise<bigint> {
  const server = createPooledRpcServer(network, 12_000);
  const raw = await simulateView(
    server,
    vaultContractId,
    network.passphrase,
    "get_total_assets"
  );
  return toBigInt(raw);
}

export interface VaultReconciliationResult {
  vault: string;
  depositCount: number;
  withdrawCount: number;
  totalDeposited: string;
  totalWithdrawn: string;
  netDepositedAssets: string;
  actualAssetChange: string;
  delta: string;
  matched: boolean;
}

/**
 * Replays stored deposit and withdraw events for a vault and compares net
 * deposited assets (`deposits - withdrawals`) with the change in
 * `get_total_assets` over the same range.
 */
export async function reconcileVaultEvents(options: {
  store: EventIndexStore;
  network: string;
  vault: string;
  endTotalAssets: bigint;
  startTotalAssets?: bigint;
  logger?: KeeperLogger;
}): Promise<VaultReconciliationResult> {
  const { store, network, vault, endTotalAssets, logger } = options;
  const startTotalAssets = options.startTotalAssets ?? 0n;
  const events = await store.listEvents(network, vault);

  let depositCount = 0;
  let withdrawCount = 0;
  let totalDeposited = 0n;
  let totalWithdrawn = 0n;

  for (const event of events) {
    if (event.type === "deposit") {
      depositCount += 1;
      totalDeposited += BigInt(event.amount);
    } else if (event.type === "withdraw") {
      withdrawCount += 1;
      totalWithdrawn += BigInt(event.usdcOut);
    }
  }

  const netDepositedAssets = totalDeposited - totalWithdrawn;
  const actualAssetChange = endTotalAssets - startTotalAssets;
  const delta = actualAssetChange - netDepositedAssets;
  const matched = delta === 0n;

  const result: VaultReconciliationResult = {
    vault,
    depositCount,
    withdrawCount,
    totalDeposited: totalDeposited.toString(),
    totalWithdrawn: totalWithdrawn.toString(),
    netDepositedAssets: netDepositedAssets.toString(),
    actualAssetChange: actualAssetChange.toString(),
    delta: delta.toString(),
    matched,
  };

  if (!matched) {
    logger?.error("[event-indexer] vault asset reconciliation mismatch", {
      ...result,
      network,
    });
  }

  return result;
}

export interface EventIndexerVaultResult {
  vault: string;
  startLedger: number;
  endLedger: number;
  cursorLedger: number;
  pagesFetched: number;
  eventsStored: number;
  eventsSkipped: number;
  deadlineReached: boolean;
  reconciliation?: VaultReconciliationResult;
}

export interface EventIndexerRunResult {
  network: string;
  latestLedger: number;
  oldestLedger: number;
  vaults: EventIndexerVaultResult[];
  failures: { vault: string; error: string }[];
  deadlineReached: boolean;
}

export interface RunEventIndexerOptions {
  store: EventIndexStore;
  network: string;
  rpcUrl: string;
  vaults: string[];
  startLedger?: number;
  pageSize?: number;
  logger: KeeperLogger;
  deadlineAt?: number;
  clock?: () => number;
  /** Injectable for tests; defaults to `fetchRpcLedgerWindow`. */
  getLedgerWindow?: () => Promise<RpcLedgerWindow>;
  /** Injectable for tests; defaults to `getVaultEvents`. */
  fetchEventsPage?: (
    vault: string,
    options: GetVaultEventsOptions
  ) => Promise<VaultEventsPage>;
  /**
   * Optional total-assets reader for the reconciliation step. When provided,
   * each vault's stored deposit/withdraw events are reconciled against
   * `get_total_assets` after indexing.
   */
  getTotalAssets?: (vault: string) => Promise<bigint>;
  /** Optional baseline `get_total_assets` at the start of the indexed range. */
  startTotalAssetsByVault?: Record<string, bigint>;
}

/**
 * Indexes decoded vault events from the stored cursor (or `startLedger` on the
 * first run) up to the RPC's latest ledger in pages of
 * `VAULT_EVENTS_DEFAULT_PAGE_SIZE`, saving the cursor after each stored page
 * and stopping at the 45-second deadline.
 */
export async function runEventIndexer(
  options: RunEventIndexerOptions
): Promise<EventIndexerRunResult> {
  const { store, network, rpcUrl, vaults, logger } = options;
  const clock = options.clock ?? Date.now;
  const deadlineAt =
    options.deadlineAt ?? clock() + EVENT_INDEX_RUN_DEADLINE_MS;
  const pageSize = options.pageSize ?? VAULT_EVENTS_DEFAULT_PAGE_SIZE;
  const getLedgerWindow =
    options.getLedgerWindow ?? (() => fetchRpcLedgerWindow(rpcUrl));
  const fetchEventsPage =
    options.fetchEventsPage ??
    ((vault, opts) => getVaultEvents(rpcUrl, vault, opts));

  const { oldestLedger, latestLedger } = await getLedgerWindow();

  const result: EventIndexerRunResult = {
    network,
    latestLedger,
    oldestLedger,
    vaults: [],
    failures: [],
    deadlineReached: false,
  };

  for (const vault of vaults) {
    if (clock() >= deadlineAt) {
      result.deadlineReached = true;
      break;
    }

    try {
      const existingCursor = await store.getCursor(network, vault);
      let startLedger: number;
      let resumeRpcCursor: string | undefined;

      if (existingCursor) {
        if (existingCursor.rpcCursor) {
          startLedger = existingCursor.ledger;
          resumeRpcCursor = existingCursor.rpcCursor;
        } else {
          startLedger = existingCursor.ledger + 1;
        }
      } else {
        startLedger = options.startLedger ?? oldestLedger;
      }

      if (!resumeRpcCursor && startLedger < oldestLedger) {
        throw new StartLedgerOutOfWindowError(startLedger, oldestLedger);
      }

      let pagesFetched = 0;
      let eventsStored = 0;
      let eventsSkipped = 0;
      let cursorLedger = existingCursor?.ledger ?? startLedger;
      let vaultDeadlineReached = false;

      if (resumeRpcCursor || startLedger <= latestLedger) {
        let rangeStart = startLedger;
        let rpcCursor = resumeRpcCursor;

        while (true) {
          if (clock() >= deadlineAt) {
            vaultDeadlineReached = true;
            result.deadlineReached = true;
            break;
          }

          const rangeEnd = Math.min(
            rangeStart + VAULT_EVENTS_MAX_LEDGER_RANGE - 1,
            latestLedger
          );
          const pageOptions: GetVaultEventsOptions = rpcCursor
            ? { cursor: rpcCursor, pageSize }
            : { startLedger: rangeStart, endLedger: rangeEnd, pageSize };

          const page = await fetchEventsPage(vault, pageOptions);
          pagesFetched += 1;

          let highestEventLedger = cursorLedger;
          for (const event of page.events) {
            if (event.type === "unknown") {
              eventsSkipped += 1;
              continue;
            }
            const inserted = await store.putEvent(network, vault, event);
            if (inserted) eventsStored += 1;
            else eventsSkipped += 1;
            if (event.ledgerSequence > highestEventLedger) {
              highestEventLedger = event.ledgerSequence;
            }
          }

          const hasMoreInRange =
            Boolean(page.nextCursor) && page.events.length >= pageSize;
          if (hasMoreInRange && page.nextCursor) {
            cursorLedger = highestEventLedger;
            await store.setCursor(network, vault, {
              ledger: cursorLedger,
              rpcCursor: page.nextCursor,
            });
            rpcCursor = page.nextCursor;
            continue;
          }

          cursorLedger = rangeEnd;
          await store.setCursor(network, vault, { ledger: cursorLedger });
          rpcCursor = undefined;

          if (rangeEnd >= latestLedger) {
            break;
          }
          rangeStart = rangeEnd + 1;
        }
      }

      const vaultResult: EventIndexerVaultResult = {
        vault,
        startLedger,
        endLedger: latestLedger,
        cursorLedger,
        pagesFetched,
        eventsStored,
        eventsSkipped,
        deadlineReached: vaultDeadlineReached,
      };

      if (options.getTotalAssets) {
        const endTotalAssets = await options.getTotalAssets(vault);
        vaultResult.reconciliation = await reconcileVaultEvents({
          store,
          network,
          vault,
          endTotalAssets,
          ...(options.startTotalAssetsByVault?.[vault] !== undefined
            ? { startTotalAssets: options.startTotalAssetsByVault[vault] }
            : {}),
          logger,
        });
      }

      result.vaults.push(vaultResult);
    } catch (err) {
      const message = errorMessage(err);
      logger.error("[event-indexer] failed to index vault", {
        vault,
        network,
        error: message,
      });
      result.failures.push({ vault, error: message });
    }
  }

  return result;
}

export interface EventIndexHealthEntry {
  vault: string;
  cursorLedger: number | null;
  latestLedger: number | null;
  lagLedgers: number | null;
  healthy: boolean;
}

export function evaluateEventIndexHealth(
  cursorLedger: number | null,
  latestLedger: number | null,
  maxLagLedgers = EVENT_INDEX_MAX_HEALTHY_LAG_LEDGERS
): { lagLedgers: number | null; healthy: boolean } {
  if (cursorLedger === null || latestLedger === null) {
    return { lagLedgers: null, healthy: false };
  }
  const lagLedgers = Math.max(0, latestLedger - cursorLedger);
  return { lagLedgers, healthy: lagLedgers <= maxLagLedgers };
}
