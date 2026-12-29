import type { VercelRequest, VercelResponse } from "@vercel/node";
import { handleGetPositions, matchesPositionEtag } from "@meridian/api-core";
import { defineReadHandler } from "../../_lib/handler.js";
import { sendResponse } from "../../_lib/middleware.js";
import { logError } from "../../_lib/logger.js";

async function handlePositions(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  const { publicKey, refresh } = req.query as {
    publicKey: string;
    refresh?: string;
  };

  const result = await handleGetPositions(publicKey, {
    refresh: refresh === "true" || refresh === "1",
  });
  if (result.error) {
    logError("positions.failed", req, result.error);
  }
  res.setHeader("Cache-Control", "no-store");
  if (result.etag) res.setHeader("ETag", result.etag);
  if (matchesPositionEtag(req.headers["if-none-match"], result.etag)) {
    res.status(304).end();
    return;
  }
  sendResponse(req, res, result.status, result.body);
}

export default defineReadHandler(
  "/api/v1/positions/{publicKey}",
  handlePositions
);
