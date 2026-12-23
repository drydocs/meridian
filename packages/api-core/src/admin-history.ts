import type { RouteResult } from "./types";
import {
  InvalidAdminHistoryCursorError,
  getAdminActionHistoryPage,
} from "@meridian/stellar-sdk-helpers";
import { APP_NETWORK } from "@meridian/shared";
import { deadlineResult, withUpstreamDeadline } from "./deadline";
import { verifyAdmin } from "./admin-auth";
import {
  selectCoordinatorVault,
  type CoordinatorVault,
} from "./coordinator-vault";

// Horizon cannot filter invoke_host_function operations by contract, so every
// page is network-wide (200 operations) and filtered only after download.
// Keep the cold-path scan small and time-boxed so one request cannot fan out
// into thousands of operations; the budget sits under the function's
// maxDuration in vercel.json.
const ADMIN_HISTORY_MAX_PAGES = 5;
const ADMIN_HISTORY_TIMEOUT_MS = 8_000;

function resolveHistoryVault(
  vaultId: string | undefined
): { ok: true; vault: CoordinatorVault } | { ok: false; result: RouteResult } {
  const selected = selectCoordinatorVault(vaultId);
  if (selected.ok) return selected;
  const trimmed = typeof vaultId === "string" ? vaultId.trim() : "";
  if (selected.status === 404 && trimmed) {
    return {
      ok: false,
      result: {
        status: 404,
        body: {
          error: "vault not found or missing contractId",
          vaultId: trimmed,
        },
      },
    };
  }
  return {
    ok: false,
    result: { status: selected.status, body: { error: selected.error } },
  };
}

/**
 * The admin history behind the admin session. Checks the Bearer token and
 * re-reads `get_admin()` before returning the same page the public history
 * route serves.
 */
export async function handleGetProtectedAdminHistory(
  vaultId: string | undefined,
  authorization: string | undefined,
  cursor?: string
): Promise<RouteResult> {
  const resolved = resolveHistoryVault(vaultId);
  if (!resolved.ok) return resolved.result;
  const authError = await verifyAdmin(resolved.vault.contractId, authorization);
  if (authError) return authError;
  return handleGetAdminHistory(resolved.vault.id, cursor);
}

/**
 * Admin actions are public on-chain data, so this page needs no session. The
 * public status page reads it through `GET /api/v1/vaults?view=history`.
 */
export async function handleGetAdminHistory(
  vaultId: string | undefined,
  cursor?: string
): Promise<RouteResult> {
  const resolved = resolveHistoryVault(vaultId);
  if (!resolved.ok) return resolved.result;
  const { id: resolvedVaultId, contractId } = resolved.vault;

  try {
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
        vaultId: resolvedVaultId,
        contractId,
        actions,
        nextCursor,
        updatedAt: new Date().toISOString(),
      },
    };
  } catch (err) {
    if (err instanceof InvalidAdminHistoryCursorError) {
      return {
        status: 400,
        body: { error: err.message, vaultId: resolvedVaultId },
      };
    }
    return {
      ...deadlineResult(err, "Failed to fetch admin history"),
    };
  }
}
