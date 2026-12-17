import type { RouteResult } from "./types";
import {
  InvalidAdminHistoryCursorError,
  getAdminActionHistoryPage,
} from "@meridian/stellar-sdk-helpers";
import { APP_NETWORK } from "@meridian/shared";
import { KNOWN_POOLS } from "@meridian/stellar-sdk-helpers";
import { deadlineResult, withUpstreamDeadline } from "./deadline";
import { verifyAdmin } from "./admin-auth";

// Horizon cannot filter invoke_host_function operations by contract, so every
// page is network-wide (200 operations) and filtered only after download.
// Keep the cold-path scan small and time-boxed so one request cannot fan out
// into thousands of operations; the budget sits under the function's
// maxDuration in vercel.json.
const ADMIN_HISTORY_MAX_PAGES = 5;
const ADMIN_HISTORY_TIMEOUT_MS = 8_000;

function historyContractId(vaultId: string): string | undefined {
  const pools =
    APP_NETWORK.network === "testnet"
      ? KNOWN_POOLS.testnet
      : KNOWN_POOLS.mainnet;
  return pools[vaultId]?.contractId;
}

/**
 * The admin history behind the admin session. Checks the Bearer token and
 * re-reads `get_admin()` before returning the same page the public history
 * route serves.
 */
export async function handleGetProtectedAdminHistory(
  vaultId: string,
  authorization: string | undefined,
  cursor?: string
): Promise<RouteResult> {
  const contractId = historyContractId(vaultId);
  if (!contractId) {
    return {
      status: 404,
      body: { error: "vault not found or missing contractId", vaultId },
    };
  }
  const authError = await verifyAdmin(contractId, authorization);
  if (authError) return authError;
  return handleGetAdminHistory(vaultId, cursor);
}

/**
 * Admin actions are public on-chain data, so this page needs no session. The
 * public status page reads it through `GET /api/v1/vaults?view=history`.
 */
export async function handleGetAdminHistory(
  vaultId: string,
  cursor?: string
): Promise<RouteResult> {
  try {
    const contractId = historyContractId(vaultId);
    if (!contractId) {
      return {
        status: 404,
        body: { error: "vault not found or missing contractId", vaultId },
      };
    }

    const { actions, nextCursor } = await withUpstreamDeadline(
      () =>
        getAdminActionHistoryPage(APP_NETWORK, contractId, {
          limit: 50,
          maxPages: ADMIN_HISTORY_MAX_PAGES,
          scanTimeoutMs: ADMIN_HISTORY_TIMEOUT_MS,
          ...(cursor !== undefined && { cursor }),
        }),
      "admin history"
    );

    return {
      status: 200,
      body: {
        vaultId,
        contractId,
        actions,
        nextCursor,
        updatedAt: new Date().toISOString(),
      },
    };
  } catch (err) {
    if (err instanceof InvalidAdminHistoryCursorError) {
      return { status: 400, body: { error: err.message, vaultId } };
    }
    return {
      ...deadlineResult(err, "Failed to fetch admin history"),
    };
  }
}
