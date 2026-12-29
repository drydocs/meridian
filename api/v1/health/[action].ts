import type { VercelRequest, VercelResponse } from "@vercel/node";
import { handleGetLiveness, handleGetReadiness } from "@meridian/api-core";
import { defineHandler, sendResponse } from "../../_lib/handler.js";
import { checkRateLimit } from "../../_lib/middleware.js";

async function handleHealth(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  const { action } = req.query;
  if (action !== "live" && action !== "ready") {
    sendResponse(req, res, 404, { error: "Unknown health action" });
    return;
  }

  // Only rate limit the ready endpoint
  if (action === "ready") {
    try {
      if (!(await checkRateLimit(req, res, { route: "read" }))) return;
    } catch (_err) {
      sendResponse(req, res, 503, {
        error: "Rate limiter unavailable; refusing to run",
      });
      return;
    }
  }

  const result =
    action === "live" ? handleGetLiveness() : await handleGetReadiness();
  res.setHeader("Cache-Control", "no-store");
  sendResponse(req, res, result.status, result.body);
}

export default defineHandler({
  route: "/api/v1/health/{action}",
  methods: ["GET"],
  rateLimit: false, // Handled manually inside for action-specific limiting
  handler: handleHealth,
});
