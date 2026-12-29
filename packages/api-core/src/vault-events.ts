import { APP_NETWORK, isValidStellarAddress } from "@meridian/shared";
import {
  consoleLogger,
  isIndexedVaultEventType,
  KNOWN_POOLS,
  loadEventIndexStore,
  type EventIndexStore,
  type IndexedVaultEvent,
  type IndexedVaultEventType,
} from "@meridian/stellar-sdk-helpers";
import type { RouteResult } from "./types";
import { deadlineResult, withUpstreamDeadline } from "./deadline";

export const VAULT_EVENTS_API_DEFAULT_LIMIT = 50;
export const VAULT_EVENTS_API_MAX_LIMIT = 200;

export type VaultEventsQuery = Record<string, string | string[] | undefined>;

function resolveVaultContractId(vault: string): string | null {
  if (/^C[A-Z2-7]{55}$/.test(vault)) return vault;
  const pools =
    APP_NETWORK.network === "testnet"
      ? KNOWN_POOLS.testnet
      : KNOWN_POOLS.mainnet;
  return pools[vault]?.contractId ?? null;
}

function encodeEventCursor(event: IndexedVaultEvent): string {
  return `${event.ledgerSequence}:${event.id}`;
}

function parseEventCursor(
  raw: string
): { ledgerSequence: number; id: string } | null {
  const sep = raw.indexOf(":");
  if (sep <= 0 || sep === raw.length - 1) return null;
  const ledgerPart = raw.slice(0, sep);
  const idPart = raw.slice(sep + 1);
  if (!/^\d+$/.test(ledgerPart)) return null;
  const ledgerSequence = Number(ledgerPart);
  if (!Number.isSafeInteger(ledgerSequence) || ledgerSequence < 1) return null;
  return { ledgerSequence, id: idPart };
}

/**
 * Returns stored, indexed events for a vault, ordered newest first, filtered
 * by optional `account`, `type` and `fromLedger` (exclusive) query parameters,
 * with cursor pagination
 * matching the position history endpoint (`limit`, `cursor`, `nextCursor`,
 * `truncated`).
 */
export async function handleGetVaultEvents(
  query: VaultEventsQuery,
  options: { store?: EventIndexStore } = {}
): Promise<RouteResult> {
  const rawVault = query["vault"];
  if (typeof rawVault !== "string" || rawVault.trim() === "") {
    return { status: 400, body: { error: "vault is required" } };
  }
  const vault = resolveVaultContractId(rawVault.trim());
  if (!vault) {
    return {
      status: 404,
      body: { error: "vault not found", vault: rawVault.trim() },
    };
  }

  const rawAccount = query["account"];
  let account: string | undefined;
  if (rawAccount !== undefined) {
    if (
      typeof rawAccount !== "string" ||
      !isValidStellarAddress(rawAccount.trim())
    ) {
      return { status: 400, body: { error: "Invalid account address" } };
    }
    account = rawAccount.trim();
  }

  const rawType = query["type"];
  let type: IndexedVaultEventType | undefined;
  if (rawType !== undefined) {
    if (typeof rawType !== "string" || !isIndexedVaultEventType(rawType)) {
      return { status: 400, body: { error: "Invalid event type" } };
    }
    type = rawType;
  }

  const rawLimit = query["limit"];
  let limit = VAULT_EVENTS_API_DEFAULT_LIMIT;
  if (rawLimit !== undefined) {
    const parsed =
      typeof rawLimit === "string" && /^\d+$/.test(rawLimit)
        ? Number(rawLimit)
        : NaN;
    if (
      !Number.isInteger(parsed) ||
      parsed < 1 ||
      parsed > VAULT_EVENTS_API_MAX_LIMIT
    ) {
      return {
        status: 400,
        body: {
          error: `limit must be an integer between 1 and ${VAULT_EVENTS_API_MAX_LIMIT}`,
        },
      };
    }
    limit = parsed;
  }

  const rawCursor = query["cursor"];
  let cursor: { ledgerSequence: number; id: string } | undefined;
  if (rawCursor !== undefined) {
    if (typeof rawCursor !== "string") {
      return { status: 400, body: { error: "Invalid cursor" } };
    }
    const parsed = parseEventCursor(rawCursor);
    if (!parsed) {
      return { status: 400, body: { error: "Invalid cursor" } };
    }
    cursor = parsed;
  }

  const rawFromLedger = query["fromLedger"];
  let fromLedger: number | undefined;
  if (rawFromLedger !== undefined) {
    const parsed =
      typeof rawFromLedger === "string" && /^\d+$/.test(rawFromLedger)
        ? Number(rawFromLedger)
        : NaN;
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      return {
        status: 400,
        body: { error: "fromLedger must be a positive integer" },
      };
    }
    fromLedger = parsed;
  }

  try {
    const store =
      options.store ??
      loadEventIndexStore(process.env, { logger: consoleLogger });
    // Asking for one extra event tells the handler whether a next page exists.
    const fetched = await withUpstreamDeadline(
      () =>
        store.listEvents(APP_NETWORK.network, vault, {
          ...(account !== undefined && { account }),
          ...(type !== undefined && { type }),
          limit: limit + 1,
          ...(cursor !== undefined && { before: cursor }),
          ...(fromLedger !== undefined && { afterLedger: fromLedger }),
        }),
      "vault events"
    );

    const page = fetched.slice(0, limit);
    const truncated = fetched.length > page.length;
    const nextCursor =
      truncated && page.length > 0
        ? encodeEventCursor(page[page.length - 1]!)
        : null;

    return {
      status: 200,
      body: {
        vault,
        events: page,
        nextCursor,
        truncated,
      },
    };
  } catch (err) {
    return {
      ...deadlineResult(err, "Failed to read vault events", 503),
    };
  }
}
