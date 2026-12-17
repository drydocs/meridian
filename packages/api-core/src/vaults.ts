import { isDefindexConfigured, APP_NETWORK } from "@meridian/shared";
import {
  fetchAllVaults,
  fetchVaultsWithCache,
  selectBestVault,
  loadVaultEventsStore,
  type VaultEvent,
} from "@meridian/stellar-sdk-helpers";
import type { RouteResult } from "./types";
import { deadlineResult, withUpstreamDeadline } from "./deadline";

export async function handleGetVaults(): Promise<RouteResult> {
  try {
    const { vaults, cached, stale, cacheAgeSeconds } =
      await withUpstreamDeadline(
        () => fetchVaultsWithCache(APP_NETWORK.network),
        "vault list"
      );
    const best = selectBestVault(vaults, {
      defindexConfigured: isDefindexConfigured(),
    });
    return {
      status: 200,
      body: {
        vaults,
        recommendedVaultId: best?.id ?? null,
        updatedAt: new Date().toISOString(),
        cached,
        ...(stale && { stale: true }),
        ...(stale && cacheAgeSeconds !== undefined && { cacheAgeSeconds }),
      },
    };
  } catch (err) {
    return {
      ...deadlineResult(err, "Failed to fetch vaults"),
    };
  }
}

/**
 * Fetches and returns a single vault by ID. Does not validate `vaultId`
 * against the known-pools registry before fetching — callers that want to
 * avoid a wasted fetch for an unrecognized ID (e.g. the Vercel handler, which
 * checks against KNOWN_POOLS to skip fetching for garbage input) should do
 * that check before calling this function.
 */
export async function handleGetVaultById(
  vaultId: string
): Promise<RouteResult> {
  try {
    const vaults = await withUpstreamDeadline(
      () => fetchAllVaults(APP_NETWORK.network),
      "vault read"
    );
    const vault = vaults.find((v) => v.id === vaultId);
    if (!vault) {
      return { status: 404, body: { error: "vault not found", vaultId } };
    }
    return { status: 200, body: vault };
  } catch (err) {
    return {
      ...deadlineResult(err, "Failed to fetch vault"),
    };
  }
}

const VAULT_EVENTS_DEFAULT_LIMIT = 100;
const VAULT_EVENTS_MAX_LIMIT = 1000;

interface VaultEventsOptions {
  vaultId: string;
  fromLedger?: number | undefined;
  limit?: number | undefined;
  account?: string | undefined;
  type?: string | undefined;
  cursor?: string | undefined;
}

/**
 * Returns vault events newest first, filtered by fromLedger (exclusive).
 * Combines with account, type, and cursor pagination.
 * The store query uses a sorted set score range, so cost does not grow with history length.
 */
export async function handleGetVaultEvents(
  options: VaultEventsOptions
): Promise<RouteResult> {
  try {
    const { vaultId, fromLedger, limit, account, type, cursor } = options;

    // Validate fromLedger
    if (fromLedger !== undefined) {
      if (!Number.isSafeInteger(fromLedger) || fromLedger < 0) {
        return {
          status: 400,
          body: { error: "fromLedger must be a non-negative integer", vaultId },
        };
      }
    }

    // Validate limit
    const pageLimit = limit ?? VAULT_EVENTS_DEFAULT_LIMIT;
    if (!Number.isSafeInteger(pageLimit) || pageLimit < 1 || pageLimit > VAULT_EVENTS_MAX_LIMIT) {
      return {
        status: 400,
        body: {
          error: `limit must be an integer between 1 and ${VAULT_EVENTS_MAX_LIMIT}`,
          vaultId,
        },
      };
    }

    // Validate cursor (if provided, it's an opaque string from a previous response)
    if (cursor !== undefined && typeof cursor !== "string") {
      return {
        status: 400,
        body: { error: "Invalid cursor", vaultId },
      };
    }

    // Get the vault contract ID
    const pools =
      APP_NETWORK.network === "testnet"
        ? (await import("@meridian/stellar-sdk-helpers")).KNOWN_POOLS.testnet
        : (await import("@meridian/stellar-sdk-helpers")).KNOWN_POOLS.mainnet;
    const pool = pools[vaultId];
    if (!pool) {
      return {
        status: 404,
        body: { error: "vault not found", vaultId },
      };
    }

    // Load the events store
    const store = loadVaultEventsStore(process.env, {
      logger: { info: console.log, warn: console.warn, error: console.error },
    });

    // If cursor is provided, decode it to get the toLedger for backward pagination
    let effectiveFromLedger = fromLedger ?? -1;
    let effectiveToLedger: number | null = null;
    const cursorStr = cursor;
    if (cursorStr) {
      try {
        const decoded = JSON.parse(Buffer.from(cursorStr, "base64").toString());
        if (typeof decoded.toLedger === "number") {
          effectiveToLedger = decoded.toLedger;
        }
      } catch {
        return {
          status: 400,
          body: { error: "Invalid cursor", vaultId },
        };
      }
    }

    // Fetch events from store
    let events: VaultEvent[];
    if (effectiveToLedger !== null) {
      // Cursor-based pagination: get events older than toLedger
      events = await store.getEventsOlderThan(
        APP_NETWORK.network,
        pool.contractId,
        effectiveToLedger,
        pageLimit + 1 // Fetch one extra to detect if there are more
      );
    } else {
      // Initial query: get events newer than fromLedger
      events = await store.getEventsNewerThan(
        APP_NETWORK.network,
        pool.contractId,
        effectiveFromLedger,
        pageLimit + 1 // Fetch one extra to detect if there are more
      );
    }

    // Apply account and type filters
    let filtered = events;
    if (account) {
      filtered = filtered.filter((e) => "caller" in e && e.caller === account);
    }
    if (type) {
      filtered = filtered.filter((e) => e.type === type);
    }

    // Check if there are more events
    const hasMore = filtered.length > pageLimit;
    const page = hasMore ? filtered.slice(0, pageLimit) : filtered;

    // Build next cursor if there are more
    let nextCursor: string | undefined;
    if (hasMore && page.length > 0) {
      const lastEvent = page[page.length - 1]!;
      nextCursor = Buffer.from(
        JSON.stringify({ toLedger: lastEvent.ledgerSequence })
      ).toString("base64");
    }

    return {
      status: 200,
      body: {
        events: page,
        nextCursor,
        updatedAt: new Date().toISOString(),
      },
    };
  } catch (err) {
    return {
      ...deadlineResult(err, "Failed to fetch vault events"),
    };
  }
}
