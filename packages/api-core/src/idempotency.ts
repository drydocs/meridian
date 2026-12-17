import { createHash } from "node:crypto";
import { APP_NETWORK, withRaceTimeout } from "@meridian/shared";
import type { RouteResult } from "./types";

/**
 * How long a completed response is replayed for a key. A client retries within
 * seconds or minutes of a timeout, so a day is generous while keeping the set
 * of stored keys bounded.
 */
export const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;

/**
 * How long an in-flight claim blocks other requests with the same key. Longer
 * than the slowest route's function budget, so a live request is never taken
 * over, and short enough that a crashed one frees its key quickly.
 */
export const IDEMPOTENCY_CLAIM_TTL_SECONDS = 90;

const KEY_PATTERN = /^[A-Za-z0-9_.:-]{1,255}$/;
const STORE_TIMEOUT_MS = 5_000;

export interface IdempotencyStore {
  /** Stores `value` only if `key` is absent. Returns whether it was stored. */
  claim(key: string, value: string, ttlSeconds: number): Promise<boolean>;
  get(key: string): Promise<string | null>;
  /** Overwrites `key` and restarts its expiry. */
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface IdempotencyOptions {
  /** Value of the `Idempotency-Key` request header. */
  idempotencyKey?: string;
  /** Injection seam for tests and alternate runtimes. */
  store?: IdempotencyStore;
}

type StoredRecord =
  | { state: "processing"; requestHash: string }
  | {
      state: "completed";
      requestHash: string;
      response: { status: number; body: unknown };
    };

class IdempotencyStoreError extends Error {
  constructor(readonly originalError: unknown) {
    super("Idempotency store unavailable");
    this.name = "IdempotencyStoreError";
  }
}

/** Per-process store: genuine local development, and tests. */
export function createInMemoryIdempotencyStore(
  now: () => number = Date.now
): IdempotencyStore {
  const entries = new Map<string, { value: string; expiresAt: number }>();
  const live = (key: string) => {
    const entry = entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now()) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  };
  return {
    async claim(key, value, ttlSeconds) {
      if (live(key)) return false;
      entries.set(key, { value, expiresAt: now() + ttlSeconds * 1000 });
      return true;
    },
    async get(key) {
      return live(key)?.value ?? null;
    },
    async set(key, value, ttlSeconds) {
      entries.set(key, { value, expiresAt: now() + ttlSeconds * 1000 });
    },
    async delete(key) {
      entries.delete(key);
    },
  };
}

/** Upstash Redis over its REST API, with no client dependency. */
export function createUpstashIdempotencyStore(options: {
  url: string;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): IdempotencyStore {
  const url = options.url.replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? STORE_TIMEOUT_MS;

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
    async claim(key, value, ttlSeconds) {
      return (
        (await command(["SET", key, value, "NX", "EX", ttlSeconds])) === "OK"
      );
    },
    async get(key) {
      const value = await command(["GET", key]);
      return typeof value === "string" ? value : null;
    },
    async set(key, value, ttlSeconds) {
      await command(["SET", key, value, "EX", ttlSeconds]);
    },
    async delete(key) {
      await command(["DEL", key]);
    },
  };
}

let localStore: IdempotencyStore | undefined;

/**
 * Picks the store from the environment. Deployed environments need Upstash:
 * a per-process store cannot serialize retries that land on different
 * serverless instances, so there it throws instead of pretending.
 */
export function loadIdempotencyStore(
  env: Record<string, string | undefined> = process.env
): IdempotencyStore {
  const url = (
    env.UPSTASH_REDIS_REST_URL ?? env.UPSTASH_REDIS_REST_KV_REST_API_URL
  )?.trim();
  const token = (
    env.UPSTASH_REDIS_REST_TOKEN ?? env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN
  )?.trim();
  if (url && token) return createUpstashIdempotencyStore({ url, token });
  if (env.VERCEL_ENV || env.NODE_ENV === "production") {
    throw new Error(
      "Idempotency requires Upstash Redis on deployed environments"
    );
  }
  localStore ??= createInMemoryIdempotencyStore();
  return localStore;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

function parseRecord(raw: string): StoredRecord | undefined {
  try {
    const parsed = JSON.parse(raw) as Partial<StoredRecord> | null;
    if (typeof parsed?.requestHash !== "string") return undefined;
    if (parsed.state === "processing") return parsed as StoredRecord;
    if (
      parsed.state === "completed" &&
      typeof parsed.response?.status === "number"
    ) {
      return parsed as StoredRecord;
    }
  } catch {
    // Fall through: an unreadable record is treated as unavailable.
  }
  return undefined;
}

const unavailable = (error?: unknown): RouteResult => ({
  status: 503,
  body: { error: "Idempotency store unavailable. Retry with the same key." },
  ...(error !== undefined && { error }),
});

/**
 * Runs `execute` at most once per `Idempotency-Key`.
 *
 * Without a key the request runs as it always did. With one, the key is
 * claimed before any work starts, so concurrent retries serialize behind it:
 * a second request gets 409 while the first is in flight, a retry with the
 * same body gets the first request's response replayed, and a retry with a
 * different body gets 409. Only successful responses are stored. A failure
 * releases the key, because the failure may be transient and the caller
 * should be able to retry with the same key. If the store is unreachable the
 * request is refused with 503 rather than run unprotected.
 */
export async function runIdempotently(
  route: string,
  body: unknown,
  options: IdempotencyOptions,
  execute: () => Promise<RouteResult>
): Promise<RouteResult> {
  const suppliedKey = options.idempotencyKey;
  if (suppliedKey === undefined) return execute();
  if (!KEY_PATTERN.test(suppliedKey)) {
    return {
      status: 400,
      body: {
        error:
          "Invalid Idempotency-Key: use 1 to 255 letters, digits, or . _ : -",
      },
    };
  }

  const requestHash = sha256(canonicalJson(body));
  const storeKey = `meridian:idempotency:${APP_NETWORK.network}:${route}:${sha256(suppliedKey)}`;

  let store: IdempotencyStore;
  try {
    store = options.store ?? loadIdempotencyStore();
  } catch (err) {
    return unavailable(new IdempotencyStoreError(err));
  }

  const processing = JSON.stringify({ state: "processing", requestHash });
  try {
    if (
      !(await store.claim(storeKey, processing, IDEMPOTENCY_CLAIM_TTL_SECONDS))
    ) {
      const raw = await store.get(storeKey);
      // The holder finished or expired between the claim and the read.
      if (raw === null) return unavailable();
      const existing = parseRecord(raw);
      if (!existing) return unavailable();
      if (existing.requestHash !== requestHash) {
        return {
          status: 409,
          body: {
            error: "Idempotency-Key was already used with a different request",
          },
        };
      }
      if (existing.state === "processing") {
        return {
          status: 409,
          body: {
            error: "A request with this Idempotency-Key is still processing",
          },
        };
      }
      return { status: existing.response.status, body: existing.response.body };
    }
  } catch (err) {
    return unavailable(new IdempotencyStoreError(err));
  }

  let result: RouteResult;
  try {
    result = await execute();
  } catch (err) {
    await store.delete(storeKey).catch(() => undefined);
    throw err;
  }

  try {
    if (result.status >= 200 && result.status < 300) {
      await store.set(
        storeKey,
        JSON.stringify({
          state: "completed",
          requestHash,
          response: { status: result.status, body: result.body },
        }),
        IDEMPOTENCY_TTL_SECONDS
      );
    } else {
      await store.delete(storeKey);
    }
  } catch {
    // The work is done and the response is real; hand it back. The claim
    // expires on its own, so a retry sees 409 until then instead of rerunning.
  }
  return result;
}
