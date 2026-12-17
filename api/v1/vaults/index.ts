import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  handleGetAdminHistory,
  handleGetPublicVaultState,
  handleGetVaults,
  handleGetVaultEvents,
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

  // The admin action history is public on-chain data. This view serves it
  // without a session so the status page can show it; the same page behind
  // the admin session is GET /api/v1/admin/history.
  if (view === "history") {
    const rawVaultId = req.query["vaultId"];
    const vaultId = typeof rawVaultId === "string" ? rawVaultId : undefined;
    if (!vaultId) {
      sendResponse(req, res, 400, { error: "vaultId is required" });
      return;
    }
    const rawCursor = req.query["cursor"];
    if (Array.isArray(rawCursor)) {
      sendResponse(req, res, 400, { error: "Invalid cursor", vaultId });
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

  // Vault events view — returns stored events newest first with cursor pagination
  // and optional fromLedger/account/type filters.
  if (view === "events") {
    const rawVaultId = req.query["vaultId"];
    const vaultId = typeof rawVaultId === "string" ? rawVaultId : undefined;
    if (!vaultId) {
      sendResponse(req, res, 400, { error: "vaultId is required" });
      return;
    }
    const rawFromLedger = req.query["fromLedger"];
    if (Array.isArray(rawFromLedger)) {
      sendResponse(req, res, 400, { error: "Invalid fromLedger", vaultId });
      return;
    }
    const fromLedger = rawFromLedger
      ? parseInt(rawFromLedger, 10)
      : undefined;
    if (fromLedger !== undefined && (!Number.isSafeInteger(fromLedger) || fromLedger < 0)) {
      sendResponse(req, res, 400, { error: "fromLedger must be a non-negative integer", vaultId });
      return;
    }
    const rawLimit = req.query["limit"];
    if (Array.isArray(rawLimit)) {
      sendResponse(req, res, 400, { error: "Invalid limit", vaultId });
      return;
    }
    const limit = rawLimit ? parseInt(rawLimit, 10) : undefined;
    const rawAccount = req.query["account"];
    if (Array.isArray(rawAccount)) {
      sendResponse(req, res, 400, { error: "Invalid account", vaultId });
      return;
    }
    const account = rawAccount ?? undefined;
    const rawType = req.query["type"];
    if (Array.isArray(rawType)) {
      sendResponse(req, res, 400, { error: "Invalid type", vaultId });
      return;
    }
    const type = rawType ?? undefined;
    const rawCursor = req.query["cursor"];
    if (Array.isArray(rawCursor)) {
      sendResponse(req, res, 400, { error: "Invalid cursor", vaultId });
      return;
    }
    const cursor = rawCursor ?? undefined;

    const events = await handleGetVaultEvents({
      vaultId,
      fromLedger,
      limit,
      account,
      type,
      cursor,
    });
    if (events.error) logError("vaults.events_failed", req, events.error);
    if (events.status === 200) {
      res.setHeader("Cache-Control", "public, s-maxage=30, stale-while-revalidate=120");
    }
    sendResponse(req, res, events.status, events.body);
    return;
  }

  const result =
    view === "state"
      ? await handleGetPublicVaultState()
      : await handleGetVaults();
  if (result.error) {
    logError("vaults.failed", req, result.error);
  }
  if (result.status === 200) {
    if (view === "state") {
      res.setHeader(
        "Cache-Control",
        "public, s-maxage=10, stale-while-revalidate=30"
      );
      sendResponse(req, res, result.status, result.body);
      return;
    }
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