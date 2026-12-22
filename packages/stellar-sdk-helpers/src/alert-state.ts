// Delivery state for the alert keeper (#1295).
//
// keeper-heartbeat.ts's store is an unconditional last-write-wins number,
// which is right for a monitoring timestamp but wrong for the alert keeper's
// ledger cursor: two overlapping runs could move it backwards, and a replayed
// ledger had no record of which alerts already went out. This store adds the
// two operations the keeper needs on top of a plain cursor: a compare-and-set
// cursor advance, and a per-event "already delivered" marker.
//
// Reuses the same UPSTASH_REDIS_REST_URL/TOKEN pair as keeper-state.ts and
// keeper-heartbeat.ts, spoken over plain `fetch` for the same reason: this
// package is bundled by the web build, so no Redis client dependency.

import { withRaceTimeout } from "@meridian/shared";
import { type KeeperLogger } from "./keeper-retry";

const DEFAULT_STORE_TIMEOUT_MS = 5_000;

/** How long a delivered marker is remembered. A ledger is never replayed
 *  after the cursor passes it, so this only has to outlive a retry window. */
export const DEFAULT_DELIVERED_TTL_SECONDS = 7 * 24 * 60 * 60;

export interface AlertStateStore {
  /** The persisted ledger cursor, or null if none is recorded. */
  getCursor(key: string): Promise<number | null>;
  /**
   * Sets the cursor to `next` only if it still equals `expected` (`null`
   * meaning "not recorded yet"). Returns whether the write happened, so a run
   * that lost a race to a concurrent run leaves the winner's cursor alone.
   */
  advanceCursor(
    key: string,
    expected: number | null,
    next: number
  ): Promise<boolean>;
  /** Whether the event behind `key` was already delivered. */
  isDelivered(key: string): Promise<boolean>;
  /** Records the event behind `key` as delivered. */
  markDelivered(key: string): Promise<void>;
}

/** Namespaced by network and vault, mirroring `alertCursorKey`. */
export function alertDeliveredKey(parts: {
  network: string;
  vaultContractId: string;
  ledgerSequence: number;
  txHash: string | undefined;
  eventIndex: number;
}): string {
  return [
    "meridian",
    "keeper",
    "alert",
    "delivered",
    parts.network,
    parts.vaultContractId,
    String(parts.ledgerSequence),
    parts.txHash ?? "-",
    String(parts.eventIndex),
  ].join(":");
}

export function createInMemoryAlertStateStore(): AlertStateStore {
  const cursors = new Map<string, number>();
  const delivered = new Set<string>();
  return {
    async getCursor(key) {
      return cursors.get(key) ?? null;
    },
    async advanceCursor(key, expected, next) {
      if ((cursors.get(key) ?? null) !== expected) return false;
      cursors.set(key, next);
      return true;
    },
    async isDelivered(key) {
      return delivered.has(key);
    },
    async markDelivered(key) {
      delivered.add(key);
    },
  };
}

const COMPARE_AND_SET_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if (current == false and ARGV[1] == '') or current == ARGV[1] then
  redis.call('SET', KEYS[1], ARGV[2])
  return 1
end
return 0
`;

export function createUpstashAlertStateStore(options: {
  url: string;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  deliveredTtlSeconds?: number;
}): AlertStateStore {
  const url = options.url.replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_STORE_TIMEOUT_MS;
  const ttl = options.deliveredTtlSeconds ?? DEFAULT_DELIVERED_TTL_SECONDS;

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
    async getCursor(key) {
      const value = await command(["GET", key]);
      if (typeof value !== "string") return null;
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : null;
    },
    async advanceCursor(key, expected, next) {
      const result = await command([
        "EVAL",
        COMPARE_AND_SET_SCRIPT,
        1,
        key,
        expected === null ? "" : String(expected),
        String(next),
      ]);
      return result === 1;
    },
    async isDelivered(key) {
      return (await command(["EXISTS", key])) === 1;
    },
    async markDelivered(key) {
      await command(["SET", key, "1", "EX", ttl]);
    },
  };
}

/**
 * Picks the alert state store from the environment. Like the heartbeat store,
 * a missing Upstash configuration only warns and falls back to per-process
 * memory, which cannot dedupe across serverless invocations.
 */
export function loadAlertStateStore(
  env: Record<string, string | undefined>,
  options: {
    logger: KeeperLogger;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  }
): AlertStateStore {
  const url = (
    env.UPSTASH_REDIS_REST_URL ?? env.UPSTASH_REDIS_REST_KV_REST_API_URL
  )?.trim();
  const token = (
    env.UPSTASH_REDIS_REST_TOKEN ?? env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN
  )?.trim();
  if (url && token) {
    return createUpstashAlertStateStore({
      url,
      token,
      ...(options.fetchImpl && { fetchImpl: options.fetchImpl }),
      ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }),
    });
  }
  const message =
    "[alert-state] no shared alert state store configured; alert dedupe and the cursor will not persist across invocations";
  if (env.VERCEL_ENV) {
    options.logger.warn(message, { store: "in-memory", env: env.VERCEL_ENV });
  } else {
    options.logger.info(message, { store: "in-memory" });
  }
  return createInMemoryAlertStateStore();
}

/**
 * Verifies read, write, and delete access against the alert state store using
 * a throwaway key so keeper-doctor can confirm end-to-end store health without
 * leaving stale keys behind.
 */
export async function probeUpstashAlertStateStore(options: {
  url: string;
  token: string;
  network: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<void> {
  const url = options.url.replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_STORE_TIMEOUT_MS;
  const nonce =
    typeof globalThis !== "undefined" && globalThis.crypto?.randomUUID
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const key = [
    "meridian",
    "keeper",
    "alert",
    "doctor-probe",
    options.network,
    nonce,
  ].join(":");
  const value = `probe:${nonce}`;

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

  await command(["SET", key, value, "EX", 60]);
  try {
    const readBack = await command(["GET", key]);
    if (readBack !== value) {
      throw new Error("Alert state store probe readback mismatch");
    }
  } finally {
    await command(["DEL", key]);
  }
}
