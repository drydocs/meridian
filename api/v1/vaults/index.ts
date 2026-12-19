import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  handleGetVaultEvents,
  handleGetAdminHistory,
  handleGetPublicVaultState,
  handleGetVaults,
} from "@meridian/api-core";
import {
  applyCors,
  checkRateLimit,
  requireGetMethod,
  sendResponse,
  vaultReadCacheControl,
  HISTORY_CACHE_CONTROL,
} from "../../_lib/middleware.js";
import { logError } from "../../_lib/logger.js";
import { createStrongETag, ifNoneMatchMatches } from "../../_lib/etag.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (applyCors(req, res)) return;
  if (requireGetMethod(req, res)) return;
  try {
    if (!(await checkRateLimit(req, res, { route: "read" }))) return;
  } catch (err) {
    logError("vaults.rate_limit_failed", req, err);
    return sendResponse(req, res, 503, {
      error: "Rate limiter unavailable; refusing to run",
    });
  }

  const view = typeof req.query?.view === "string" ? req.query.view : undefined;

  // The admin action history is public on-chain data. This view serves it
  // without a session so the status page can show it; the same page behind
  // the admin session is GET /api/v1/admin/history.
  if (view === "history") {
    const rawVaultId = req.query["vaultId"];
    const vaultId = typeof rawVaultId === "string" ? rawVaultId : undefined;
    if (!vaultId)
      return sendResponse(req, res, 400, { error: "vaultId is required" });
    const rawCursor = req.query["cursor"];
    if (Array.isArray(rawCursor))
      return sendResponse(req, res, 400, { error: "Invalid cursor", vaultId });
    const history = await handleGetAdminHistory(vaultId, rawCursor);
    if (history.error) logError("vaults.history_failed", req, history.error);
    if (history.status === 200) {
      res.setHeader("Cache-Control", HISTORY_CACHE_CONTROL);
    }
    return sendResponse(req, res, history.status, history.body);
  }

  if (view === "events") {
    const rawVaultId = req.query["vaultId"];
    const vaultId = typeof rawVaultId === "string" ? rawVaultId : undefined;
    if (!vaultId)
      return sendResponse(req, res, 400, { error: "vaultId is required" });
    const rawBeforeLedger = req.query["beforeLedger"];
    const rawCursor = req.query["cursor"];
    if (Array.isArray(rawBeforeLedger))
      return sendResponse(req, res, 400, { error: "Invalid beforeLedger" });
    if (Array.isArray(rawCursor))
      return sendResponse(req, res, 400, { error: "Invalid cursor" });
    const result = await handleGetVaultEvents(
      vaultId,
      rawBeforeLedger,
      rawCursor
    );
    if (result.error) logError("vaults.events_failed", req, result.error);
    return sendResponse(req, res, result.status, result.body);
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
      return sendResponse(req, res, result.status, result.body);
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
      return res.status(304).end();
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.status(200).send(body);
  }
  return sendResponse(req, res, result.status, result.body);
}
