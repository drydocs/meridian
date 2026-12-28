import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  handleDepositRequest,
  handleWithdrawRequest,
  handleWithdrawAssetsRequest,
  handleSubmitRequest,
  handleSetPausedRequest,
  handleCancelMigrationRequest,
  handleAddTrustlineRequest,
  handleQuoteRequest,
  handleTxStatusRequest,
} from "@meridian/api-core";
import { defineHandler, sendResponse } from "../../_lib/handler.js";
import { readJsonBody, checkRateLimit } from "../../_lib/middleware.js";
import { logError } from "../../_lib/logger.js";

// Consolidated from four separate files (deposit/withdraw/submit/add-trustline)
// to stay under Vercel's per-deployment Serverless Functions cap. URL paths
// are unchanged: Vercel's [action].ts dynamic segment routes
// /api/v1/tx/deposit, /api/v1/tx/withdraw, etc. to this one file with
// req.query.action set accordingly.
const ACTIONS = {
  deposit: handleDepositRequest,
  withdraw: handleWithdrawRequest,
  "withdraw-assets": handleWithdrawAssetsRequest,
  submit: handleSubmitRequest,
  "add-trustline": handleAddTrustlineRequest,
  "set-paused": handleSetPausedRequest,
  "cancel-migration": handleCancelMigrationRequest,
  quote: handleQuoteRequest,
} as const;

type Action = keyof typeof ACTIONS;

function isAction(value: unknown): value is Action {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(ACTIONS, value)
  );
}

async function handleTx(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  const action = req.query.action;
  const isGet = req.method === "GET";

  // On GET the dynamic segment carries a transaction hash, not an action.
  if (isGet ? isAction(action) : req.method !== "POST") {
    res.setHeader("Allow", isAction(action) ? "POST" : "GET");
    sendResponse(req, res, 405, { error: "Method not allowed" });
    return;
  }
  if (!isGet && !isAction(action)) {
    sendResponse(req, res, 404, { error: "Unknown action" });
    return;
  }

  const rateLimitRoute = isGet
    ? "read"
    : action === "submit"
      ? "tx-submit"
      : "tx-build";

  // Rate limiting with dynamic route
  try {
    if (!(await checkRateLimit(req, res, { route: rateLimitRoute }))) return;
  } catch (_err) {
    logError("tx.rate_limit_failed", req, _err);
    sendResponse(req, res, 503, {
      error: "Rate limiter unavailable; refusing to run",
    });
    return;
  }

  if (isGet) {
    const result = await handleTxStatusRequest(action);
    if (result.error) {
      logError("tx.status_failed", req, result.error);
    }
    sendResponse(req, res, result.status, result.body);
    return;
  }

  const parsed = await readJsonBody(req, res);
  if (!parsed.ok) return;

  const rawKey = req.headers["idempotency-key"];
  const result = await ACTIONS[action as Action](
    parsed.body,
    typeof rawKey === "string" ? { idempotencyKey: rawKey } : {}
  );
  if (result.error) {
    logError("tx.failed", req, result.error, { action });
  }
  sendResponse(req, res, result.status, result.body);
}

export default defineHandler({
  route: "/api/v1/tx/{action}",
  rateLimit: false, // Handled manually inside handler for dynamic route
  handler: handleTx,
});
