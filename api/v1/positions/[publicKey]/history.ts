import type { VercelRequest, VercelResponse } from "@vercel/node";
import { handleGetPositionHistory } from "@meridian/api-core";
import { defineReadHandler } from "../../../_lib/handler.js";
import { sendResponse } from "../../../_lib/middleware.js";
import { logError } from "../../../_lib/logger.js";

async function handlePositionHistory(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  const { publicKey, days, resolution, limit, cursor } = req.query as {
    publicKey: string;
    days?: string;
    resolution?: string;
    limit?: string;
    cursor?: string;
  };

  const result = await handleGetPositionHistory(
    publicKey,
    days,
    resolution,
    limit,
    cursor
  );
  if (result.error) {
    logError("positions.history.failed", req, result.error);
  }
  res.setHeader("Cache-Control", "no-store");
  sendResponse(req, res, result.status, result.body);
}

export default defineReadHandler(
  "/api/v1/positions/{publicKey}/history",
  handlePositionHistory
);
