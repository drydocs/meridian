import type { VercelRequest, VercelResponse } from "@vercel/node";
import { handleGetConfig } from "@meridian/api-core";
import { defineHandler, sendResponse } from "../_lib/handler.js";
import { checkRateLimit, configCacheControl } from "../_lib/middleware.js";

async function handleConfig(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  // Rate limiting
  try {
    if (!(await checkRateLimit(req, res))) return;
  } catch (_err) {
    console.error("[config] rate limit check failed:", _err);
    res
      .status(503)
      .json({ error: "Rate limiter unavailable; refusing to run" });
    return;
  }
  
  const result = await handleGetConfig();
  if (result.error) {
    console.error("[config] active adapter lookup failed:", result.error);
  }
  res.setHeader(
    "Cache-Control",
    configCacheControl(result.error !== undefined)
  );
  sendResponse(req, res, result.status, result.body);
}

export default defineHandler({
  route: "/api/v1/config",
  methods: ["GET"],
  rateLimit: false, // Handled manually inside
  handler: handleConfig,
});
