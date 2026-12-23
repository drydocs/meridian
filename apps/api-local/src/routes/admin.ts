import type { FastifyPluginAsync } from "fastify";
import {
  createAdminChallenge,
  handleGetGovernanceState,
  handleGetProtectedAdminHistory,
  handleGetTreasurySummary,
  handleGetVaultState,
  verifyAdminChallenge,
} from "@meridian/api-core";

export const adminRoute: FastifyPluginAsync = async (app) => {
  app.post("/challenge", async (req, reply) => {
    const body = req.body as Record<string, unknown> | null | undefined;
    const query = req.query as Record<string, string | string[] | undefined>;
    const address =
      typeof body?.address === "string" ? body.address : undefined;
    if (!address) return reply.code(400).send({ error: "address is required" });
    const rawVault = body?.vault ?? body?.vaultId ?? query?.vault;
    if (Array.isArray(rawVault)) {
      return reply.code(400).send({ error: "Invalid vault" });
    }
    const vaultId = typeof rawVault === "string" ? rawVault : undefined;
    const result =
      vaultId !== undefined
        ? await createAdminChallenge(address, { vaultId })
        : await createAdminChallenge(address);
    if (result.error)
      req.log.error(result.error, "[admin] challenge creation failed");
    return reply.code(result.status).send(result.body);
  });

  app.post("/verify", async (req, reply) => {
    const body = req.body as Record<string, unknown> | null | undefined;
    const query = req.query as Record<string, string | string[] | undefined>;
    const address =
      typeof body?.address === "string" ? body.address : undefined;
    const challenge =
      typeof body?.challenge === "string" ? body.challenge : undefined;
    const signature =
      typeof body?.signature === "string" ? body.signature : undefined;
    if (!address || !challenge || !signature) {
      return reply
        .code(400)
        .send({ error: "address, challenge and signature are required" });
    }
    const rawVault = body?.vault ?? body?.vaultId ?? query?.vault;
    if (Array.isArray(rawVault)) {
      return reply.code(400).send({ error: "Invalid vault" });
    }
    const vaultId = typeof rawVault === "string" ? rawVault : undefined;
    const result = await verifyAdminChallenge({
      address,
      challenge,
      signature,
      ...(vaultId !== undefined && { vaultId }),
    });
    if (result.error) req.log.error(result.error, "[admin] verify failed");
    return reply.code(result.status).send(result.body);
  });

  app.get("/vault-state", async (req, reply) => {
    const query = req.query as Record<string, string | string[] | undefined>;
    const rawVault = query?.vault;
    if (Array.isArray(rawVault)) {
      return reply.code(400).send({ error: "Invalid vault" });
    }
    const result =
      rawVault !== undefined
        ? await handleGetVaultState(req.headers.authorization, rawVault)
        : await handleGetVaultState(req.headers.authorization);
    if (result.error)
      req.log.error(result.error, "[admin] failed to read vault state");
    return reply
      .header("Cache-Control", "no-store")
      .code(result.status)
      .send(result.body);
  });

  app.get("/governance", async (req, reply) => {
    const query = req.query as Record<string, string | string[] | undefined>;
    const rawVault = query?.vault;
    if (Array.isArray(rawVault)) {
      return reply.code(400).send({ error: "Invalid vault" });
    }
    const result =
      rawVault !== undefined
        ? await handleGetGovernanceState(req.headers.authorization, rawVault)
        : await handleGetGovernanceState(req.headers.authorization);
    if (result.error)
      req.log.error(result.error, "[admin] failed to read governance state");
    return reply
      .header("Cache-Control", "no-store")
      .code(result.status)
      .send(result.body);
  });

  app.get("/treasury", async (req, reply) => {
    const result = await handleGetTreasurySummary(
      req.headers.authorization,
      req.query as Record<string, string | string[] | undefined>
    );
    if (result.error)
      req.log.error(result.error, "[admin] failed to read treasury summary");
    return reply
      .header("Cache-Control", "no-store")
      .code(result.status)
      .send(result.body);
  });

  app.get("/history", async (req, reply) => {
    const query = req.query as {
      vault?: string | string[];
      vaultId?: string | string[];
      cursor?: string | string[];
    };
    const rawVault = query.vault ?? query.vaultId;
    if (Array.isArray(rawVault)) {
      return reply.code(400).send({ error: "Invalid vault" });
    }
    if (Array.isArray(query.cursor)) {
      return reply.code(400).send({
        error: "Invalid cursor",
        ...(rawVault !== undefined && { vaultId: rawVault }),
      });
    }

    const result = await handleGetProtectedAdminHistory(
      rawVault,
      req.headers.authorization,
      query.cursor
    );
    if (result.error)
      req.log.error(result.error, "[admin] failed to read admin history");
    return reply
      .header("Cache-Control", "no-store")
      .code(result.status)
      .send(result.body);
  });

  for (const url of ["/vault-state", "/governance", "/treasury", "/history"]) {
    app.route({
      method: ["POST", "PUT", "PATCH", "DELETE"],
      url,
      handler: async (_req, reply) =>
        reply
          .code(405)
          .header("Allow", "GET")
          .send({ error: "Method not allowed" }),
    });
  }

  for (const url of ["/challenge", "/verify"]) {
    app.route({
      method: ["GET", "PUT", "PATCH", "DELETE"],
      url,
      handler: async (_req, reply) =>
        reply
          .code(405)
          .header("Allow", "POST")
          .send({ error: "Method not allowed" }),
    });
  }
};
