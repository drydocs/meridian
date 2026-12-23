import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  handleGetAdminHistory,
  handleGetCoordinatorVaults,
  handleGetPublicVaultState,
  handleGetVaultEvents,
  handleGetVaults,
} from "@meridian/api-core";
import { defineReadHandler } from "../../_lib/handler.js";
import { createStrongETag, ifNoneMatchMatches } from "../../_lib/etag.js";
import {
  vaultReadCacheControl,
  HISTORY_CACHE_CONTROL,
  sendResponse,
} from "../../_lib/middleware.js";
import { logError } from "../../_lib/logger.js";

async function handleVaults(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  const view = typeof req.query?.view === "string" ? req.query.view : undefined;

  if (view === "list") {
    const list = handleGetCoordinatorVaults();
    res.setHeader("Cache-Control", vaultReadCacheControl());
    sendResponse(req, res, list.status, list.body);
    return;
  }

  // The admin action history is public on-chain data. This view serves it
  // without a session so the status page can show it; the same page behind
  // the admin session is GET /api/v1/admin/history.
  if (view === "history") {
    const rawVault = req.query["vault"] ?? req.query["vaultId"];
    if (Array.isArray(rawVault)) {
      sendResponse(req, res, 400, { error: "Invalid vault" });
      return;
    }
    const vaultId = typeof rawVault === "string" ? rawVault : undefined;
    const rawCursor = req.query["cursor"];
    if (Array.isArray(rawCursor)) {
      sendResponse(req, res, 400, {
        error: "Invalid cursor",
        ...(vaultId !== undefined && { vaultId }),
      });
      return;
    }
    const history = await handleGetAdminHistory(vaultId, rawCursor);
    if (history.error) logError("vaults.history_failed", req, history.error);
    if (history.status === 200) {
      res.setHeader("Cache-Control", HISTORY_CACHE_CONTROL);
    }
    sendResponse(req, res, history.status, history.body);
    return;
  }

  if (view === "events") {
    const events = await handleGetVaultEvents(req.query);
    if (events.error) logError("vaults.events_failed", req, events.error);
    if (events.status === 200) {
      res.setHeader("Cache-Control", HISTORY_CACHE_CONTROL);
    }
    sendResponse(req, res, events.status, events.body);
    return;
  }

  if (view === "state") {
    const rawVault = req.query["vault"];
    if (Array.isArray(rawVault)) {
      sendResponse(req, res, 400, { error: "Invalid vault" });
      return;
    }
    const state =
      rawVault !== undefined
        ? await handleGetPublicVaultState(rawVault)
        : await handleGetPublicVaultState();
    if (state.error) logError("vaults.failed", req, state.error);
    if (state.status === 200) {
      res.setHeader(
        "Cache-Control",
        "public, s-maxage=10, stale-while-revalidate=30"
      );
    }
    sendResponse(req, res, state.status, state.body);
    return;
  }

  const result = await handleGetVaults();
  if (result.error) {
    logError("vaults.failed", req, result.error);
  }
  if (result.status === 200) {
    const body = JSON.stringify(result.body);
    if (body === undefined) {
      throw new TypeError("Vault list response is not JSON serializable");
    }
    // updatedAt and cached change on every request, so they stay out of the
    // tag. It then only changes when the vaults or the recommendation do.
    const {
      updatedAt: _updatedAt,
      cached: _cached,
      ...stable
    } = result.body as Record<string, unknown>;
    const etag = createStrongETag(JSON.stringify(stable));
    res.setHeader("Cache-Control", vaultReadCacheControl());
    res.setHeader("ETag", etag);
    if (ifNoneMatchMatches(req.headers["if-none-match"], etag)) {
      res.status(304).end();
      return;
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.status(200).send(body);
    return;
  }
  sendResponse(req, res, result.status, result.body);
}

export default defineReadHandler("/api/v1/vaults", handleVaults);
