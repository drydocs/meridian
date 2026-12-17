// Vault events store (#1571 follow-up).
//
// Events are stored in a Redis sorted set scored by ledger sequence number,
// allowing efficient range queries for events newer than a given ledger.
// This module provides both an in-memory implementation for tests/local dev
// and an Upstash Redis implementation for production.

import { withRaceTimeout } from "@meridian/shared";
import { type KeeperLogger } from "./keeper-retry";
import type { VaultEvent } from "./vault-events";

export interface VaultEventsStore {
  /** Appends events, scored by their ledger sequence. */
  append(network: string, vaultContractId: string, events: VaultEvent[]): Promise<void>;
  /** Returns events with ledger > fromLedger, newest first, up to limit. */
  getEventsNewerThan(
    network: string,
    vaultContractId: string,
    fromLedger: number,
    limit: number
  ): Promise<VaultEvent[]>;
  /** Returns events with ledger < toLedger, newest first, up to limit. */
  getEventsOlderThan(
    network: string,
    vaultContractId: string,
    toLedger: number,
    limit: number
  ): Promise<VaultEvent[]>;
  /** Returns the highest ledger stored, or null if empty. */
  getHighestLedger(network: string, vaultContractId: string): Promise<number | null>;
}

function vaultEventsKey(network: string, vaultContractId: string): string {
  return ["meridian", "vault-events", network, vaultContractId].join(":");
}

function isVaultEvent(value: unknown): value is VaultEvent {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.ledgerSequence === "number" &&
    typeof v.transactionHash === "string" &&
    typeof v.type === "string"
  );
}

function parseEvent(raw: unknown): VaultEvent | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isVaultEvent(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function serializeEvent(event: VaultEvent): string {
  return JSON.stringify(event);
}

/** Per-process store, for tests and local dev. Shares nothing across invocations. */
export function createInMemoryVaultEventsStore(): VaultEventsStore {
  const series = new Map<string, VaultEvent[]>();
  return {
    async append(network, vaultContractId, events) {
      if (events.length === 0) return;
      const key = vaultEventsKey(network, vaultContractId);
      const list = [...(series.get(key) ?? []), ...events].sort(
        (a, b) => a.ledgerSequence - b.ledgerSequence
      );
      series.set(key, list);
    },
    async getEventsNewerThan(network, vaultContractId, fromLedger, limit) {
      const key = vaultEventsKey(network, vaultContractId);
      return (series.get(key) ?? [])
        .filter((e) => e.ledgerSequence > fromLedger)
        .sort((a, b) => b.ledgerSequence - a.ledgerSequence)
        .slice(0, limit);
    },
    async getEventsOlderThan(network, vaultContractId, toLedger, limit) {
      const key = vaultEventsKey(network, vaultContractId);
      return (series.get(key) ?? [])
        .filter((e) => e.ledgerSequence < toLedger)
        .sort((a, b) => b.ledgerSequence - a.ledgerSequence)
        .slice(0, limit);
    },
    async getHighestLedger(network, vaultContractId) {
      const key = vaultEventsKey(network, vaultContractId);
      const list = series.get(key) ?? [];
      if (list.length === 0) return null;
      return Math.max(...list.map((e) => e.ledgerSequence));
    },
  };
}

/**
 * Upstash Redis store over the REST API. Each vault's events are a sorted set
 * scored by ledger sequence, so we can efficiently query events newer than
 * a given ledger using ZRANGEBYSCORE.
 */
export function createUpstashVaultEventsStore(options: {
  url: string;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): VaultEventsStore {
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

  function parseMembers(result: unknown): VaultEvent[] {
    if (!Array.isArray(result)) return [];
    return result
      .map(parseEvent)
      .filter((e): e is VaultEvent => e !== null);
  }

  return {
    async append(network, vaultContractId, events) {
      if (events.length === 0) return;
      const key = vaultEventsKey(network, vaultContractId);
      // Batch ZADD: score is ledgerSequence, member is JSON string
      const args: (string | number)[] = ["ZADD", key];
      for (const event of events) {
        args.push(event.ledgerSequence, serializeEvent(event));
      }
      await command(args);
    },
    async getEventsNewerThan(network, vaultContractId, fromLedger, limit) {
      const key = vaultEventsKey(network, vaultContractId);
      // ZREVRANGEBYSCORE returns highest score first (newest first)
      // Score range: (fromLedger, +inf] means strictly greater than fromLedger
      const result = await command([
        "ZREVRANGEBYSCORE",
        key,
        "+inf",
        `(${fromLedger}`,
        "LIMIT",
        "0",
        String(limit),
      ]);
      return parseMembers(result);
    },
    async getEventsOlderThan(network, vaultContractId, toLedger, limit) {
      const key = vaultEventsKey(network, vaultContractId);
      // ZREVRANGEBYSCORE returns highest score first (newest first)
      // Score range: -inf to (toLedger) means strictly less than toLedger
      const result = await command([
        "ZREVRANGEBYSCORE",
        key,
        `(${toLedger}`,
        "-inf",
        "LIMIT",
        "0",
        String(limit),
      ]);
      return parseMembers(result);
    },
    async getHighestLedger(network, vaultContractId) {
      const key = vaultEventsKey(network, vaultContractId);
      const result = await command(["ZREVRANGE", key, 0, 0, "WITHSCORES"]);
      if (!Array.isArray(result) || result.length < 2) return null;
      // Result is [member, score, member, score, ...]
      const score = Number(result[1]);
      return Number.isFinite(score) ? score : null;
    },
  };
}

/**
 * Picks the events store from the environment. Without Upstash it falls
 * back to a per-process in-memory store, which is fine locally but records
 * nothing durable on serverless, so it warns on a deployed environment.
 */
export function loadVaultEventsStore(
  env: Record<string, string | undefined>,
  options: {
    logger: KeeperLogger;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  }
): VaultEventsStore {
  const url = (
    env.UPSTASH_REDIS_REST_URL ?? env.UPSTASH_REDIS_REST_KV_REST_API_URL
  )?.trim();
  const token = (
    env.UPSTASH_REDIS_REST_TOKEN ?? env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN
  )?.trim();
  if (url && token) {
    return createUpstashVaultEventsStore({
      url,
      token,
      ...(options.fetchImpl && { fetchImpl: options.fetchImpl }),
      ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }),
    });
  }
  const message =
    "[vault-events-store] no shared events store configured; events will not persist across invocations";
  if (env.VERCEL_ENV) {
    options.logger.warn(message, { store: "in-memory", env: env.VERCEL_ENV });
  } else {
    options.logger.info(message, { store: "in-memory" });
  }
  return createInMemoryVaultEventsStore();
}