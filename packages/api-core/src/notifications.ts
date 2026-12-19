import { APP_NETWORK } from "@meridian/shared";
import { rpc } from "@stellar/stellar-sdk";
import {
  getVaultEvents,
  KNOWN_POOLS,
  VAULT_EVENTS_MAX_LEDGER_RANGE,
} from "@meridian/stellar-sdk-helpers";
import type { RouteResult } from "./types";
import { deadlineResult, withUpstreamDeadline } from "./deadline";

const EVENTS_PAGE_SIZE = 1_000;

function notificationVaultContractId(vaultId: string): string | undefined {
  const pools =
    APP_NETWORK.network === "testnet"
      ? KNOWN_POOLS.testnet
      : KNOWN_POOLS.mainnet;
  const pool = pools[vaultId];
  return pool?.protocol === "meridian" ? pool.contractId : undefined;
}

/**
 * Reads a bounded ledger window of public vault events for the local
 * notification centre. `beforeLedger` is exclusive, so adjacent windows
 * cannot overlap.
 */
export async function handleGetVaultEvents(
  vaultId: string,
  rawBeforeLedger?: string,
  rawCursor?: string
): Promise<RouteResult> {
  const contractId = notificationVaultContractId(vaultId);
  if (!contractId) {
    return { status: 404, body: { error: "vault not found", vaultId } };
  }

  let beforeLedger: number | undefined;
  if (rawBeforeLedger !== undefined) {
    beforeLedger = /^\d+$/.test(rawBeforeLedger)
      ? Number(rawBeforeLedger)
      : NaN;
    if (!Number.isSafeInteger(beforeLedger) || beforeLedger < 1) {
      return {
        status: 400,
        body: { error: "beforeLedger must be a positive integer", vaultId },
      };
    }
  }
  if (rawCursor !== undefined && rawCursor.length === 0) {
    return { status: 400, body: { error: "cursor cannot be empty", vaultId } };
  }
  if (rawBeforeLedger !== undefined && rawCursor !== undefined) {
    return {
      status: 400,
      body: { error: "cursor cannot be combined with beforeLedger", vaultId },
    };
  }

  try {
    const result = await withUpstreamDeadline(
      async () => {
        if (rawCursor !== undefined) {
          const page = await getVaultEvents(APP_NETWORK.rpcUrl, contractId, {
            cursor: rawCursor,
            pageSize: EVENTS_PAGE_SIZE,
          });
          return {
            events: page.events,
            ...(page.events.length >= EVENTS_PAGE_SIZE &&
              page.nextCursor && { nextCursor: page.nextCursor }),
          };
        }
        const latest =
          beforeLedger === undefined
            ? (await new rpc.Server(APP_NETWORK.rpcUrl).getLatestLedger())
                .sequence
            : beforeLedger - 1;
        const endLedger = Math.max(0, latest);
        const startLedger = Math.max(
          1,
          endLedger - VAULT_EVENTS_MAX_LEDGER_RANGE + 1
        );
        if (endLedger < startLedger) {
          return { events: [], startLedger, endLedger };
        }
        const page = await getVaultEvents(APP_NETWORK.rpcUrl, contractId, {
          startLedger,
          endLedger,
          pageSize: EVENTS_PAGE_SIZE,
        });
        return {
          events: page.events,
          startLedger,
          endLedger,
          ...(page.events.length >= EVENTS_PAGE_SIZE &&
            page.nextCursor && { nextCursor: page.nextCursor }),
        };
      },
      "vault events"
    );
    return { status: 200, body: { vaultId, ...result } };
  } catch (error) {
    return {
      ...deadlineResult(error, "Failed to fetch vault events", 503),
    };
  }
}
