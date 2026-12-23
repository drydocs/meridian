import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  createAdminChallenge,
  handleGetGovernanceState,
  handleGetProtectedAdminHistory,
  handleGetTreasurySummary,
  handleGetVaultState,
  verifyAdminChallenge,
} from "@meridian/api-core";
import { defineHandler, sendResponse } from "../../_lib/handler.js";
import { logError } from "../../_lib/logger.js";

async function handleAdmin(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  const rawResource = req.query?.resource;
  const resource = typeof rawResource === "string" ? rawResource : undefined;

  if (resource === "challenge") {
    const body = req.body as Record<string, unknown> | null | undefined;
    const address =
      typeof body?.address === "string" ? body.address : undefined;
    if (!address) {
      sendResponse(req, res, 400, { error: "address is required" });
      return;
    }
    const rawVault = body?.vault ?? body?.vaultId ?? req.query?.vault;
    if (Array.isArray(rawVault)) {
      sendResponse(req, res, 400, { error: "Invalid vault" });
      return;
    }
    const vaultId = typeof rawVault === "string" ? rawVault : undefined;
    const result =
      vaultId !== undefined
        ? await createAdminChallenge(address, { vaultId })
        : await createAdminChallenge(address);
    if (result.error) logError("admin.challenge_failed", req, result.error);
    sendResponse(req, res, result.status, result.body);
    return;
  }

  if (resource === "verify") {
    const body = req.body as Record<string, unknown> | null | undefined;
    const address =
      typeof body?.address === "string" ? body.address : undefined;
    const challenge =
      typeof body?.challenge === "string" ? body.challenge : undefined;
    const signature =
      typeof body?.signature === "string" ? body.signature : undefined;
    if (!address || !challenge || !signature) {
      sendResponse(req, res, 400, {
        error: "address, challenge and signature are required",
      });
      return;
    }
    const rawVault = body?.vault ?? body?.vaultId ?? req.query?.vault;
    if (Array.isArray(rawVault)) {
      sendResponse(req, res, 400, { error: "Invalid vault" });
      return;
    }
    const vaultId = typeof rawVault === "string" ? rawVault : undefined;
    const result = await verifyAdminChallenge({
      address,
      challenge,
      signature,
      ...(vaultId !== undefined && { vaultId }),
    });
    if (result.error) logError("admin.verify_failed", req, result.error);
    sendResponse(req, res, result.status, result.body);
    return;
  }

  if (resource === "vault-state") {
    const rawVault = req.query?.["vault"];
    if (Array.isArray(rawVault)) {
      sendResponse(req, res, 400, { error: "Invalid vault" });
      return;
    }
    const result =
      rawVault !== undefined
        ? await handleGetVaultState(req.headers.authorization, rawVault)
        : await handleGetVaultState(req.headers.authorization);
    if (result.error) logError("admin.vault_state_failed", req, result.error);
    res.setHeader("Cache-Control", "no-store");
    sendResponse(req, res, result.status, result.body);
    return;
  }

  if (resource === "governance") {
    const rawVault = req.query?.["vault"];
    if (Array.isArray(rawVault)) {
      sendResponse(req, res, 400, { error: "Invalid vault" });
      return;
    }
    const result =
      rawVault !== undefined
        ? await handleGetGovernanceState(req.headers.authorization, rawVault)
        : await handleGetGovernanceState(req.headers.authorization);
    if (result.error) logError("admin.governance_failed", req, result.error);
    res.setHeader("Cache-Control", "no-store");
    sendResponse(req, res, result.status, result.body);
    return;
  }

  if (resource === "treasury") {
    const result = await handleGetTreasurySummary(
      req.headers.authorization,
      req.query
    );
    if (result.error) logError("admin.treasury_failed", req, result.error);
    res.setHeader("Cache-Control", "no-store");
    sendResponse(req, res, result.status, result.body);
    return;
  }

  if (resource === "history") {
    const rawVault = req.query?.["vault"] ?? req.query?.["vaultId"];
    if (Array.isArray(rawVault)) {
      sendResponse(req, res, 400, { error: "Invalid vault" });
      return;
    }
    const vaultId = typeof rawVault === "string" ? rawVault : undefined;

    const rawCursor = req.query?.["cursor"];
    if (Array.isArray(rawCursor)) {
      sendResponse(req, res, 400, {
        error: "Invalid cursor",
        ...(vaultId !== undefined && { vaultId }),
      });
      return;
    }
    const result = await handleGetProtectedAdminHistory(
      vaultId,
      req.headers.authorization,
      rawCursor
    );
    if (result.error) logError("admin.history_failed", req, result.error);
    res.setHeader("Cache-Control", "no-store");
    sendResponse(req, res, result.status, result.body);
    return;
  }

  sendResponse(req, res, 404, { error: "Unknown resource" });
}

export default defineHandler({
  route: "/api/v1/admin/{resource}",
  checkMethod: (req, res) => {
    const rawResource = req.query?.resource;
    const resource = typeof rawResource === "string" ? rawResource : undefined;

    // Define allowed methods per resource
    let allowedMethods: string[];
    if (resource === "challenge" || resource === "verify") {
      allowedMethods = ["POST"];
    } else if (
      resource === "vault-state" ||
      resource === "governance" ||
      resource === "treasury" ||
      resource === "history"
    ) {
      allowedMethods = ["GET"];
    } else {
      allowedMethods = ["GET", "POST"];
    }

    if (!req.method || !allowedMethods.includes(req.method.toUpperCase())) {
      res.setHeader("Allow", allowedMethods.join(", "));
      sendResponse(req, res, 405, { error: "Method not allowed" });
      return true;
    }
    return false;
  },
  rateLimit: { route: "admin" },
  handler: handleAdmin,
});
