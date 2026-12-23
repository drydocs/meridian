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
  if (!isAction(action)) {
    sendResponse(req, res, 404, { error: "Unknown action" });
    return;
  }

  const rateLimitRoute = action === "submit" ? "tx-submit" : "tx-build";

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

  const parsed = await readJsonBody(req, res);
  if (!parsed.ok) return;

  const rawKey = req.headers["idempotency-key"];
  const result = await ACTIONS[action](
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
  methods: ["POST"],
  rateLimit: false, // Handled manually inside handler for dynamic route
  handler: handleTx,
});
