import type { FastifyPluginAsync } from "fastify";
import {
  handleGetKeeperDoctor,
  handleGetKeeperHealth,
  handleGetKeeperPlan,
  isCronAuthorizationValid,
  isCronSecretConfiguredEnv,
} from "@meridian/api-core";

function authorizationHeader(
  header: string | string[] | undefined
): string | undefined {
  return Array.isArray(header) ? header[0] : header;
}

// Only the read-only health check, planning view, and doctor diagnostics are
// mirrored here for local dev — unlike /api/v1/vaults, accrue/rebalance are
// cron-invoked Vercel functions that sign real transactions off a funded
// keeper account and are deliberately not wired into the local Fastify server.
export const keepersRoute: FastifyPluginAsync = async (app) => {
  app.get("/health", async (req, reply) => {
    const result = await handleGetKeeperHealth();
    if (result.error) {
      req.log.error(result.error, "[keepers] failed to read keeper health");
    }
    reply.header("Cache-Control", "no-store");
    return reply.code(result.status).send(result.body);
  });

  app.get("/plan", async (req, reply) => {
    if (!isCronSecretConfiguredEnv()) {
      return reply.code(503).send({ error: "CRON_SECRET is not configured" });
    }
    if (
      !isCronAuthorizationValid(authorizationHeader(req.headers.authorization))
    ) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const result = await handleGetKeeperPlan();
    if (result.error) {
      req.log.error(result.error, "[keepers] failed to build keeper plan");
    }
    reply.header("Cache-Control", "no-store");
    return reply.code(result.status).send(result.body);
  });

  app.get("/doctor", async (req, reply) => {
    if (!isCronSecretConfiguredEnv()) {
      return reply.code(503).send({ error: "CRON_SECRET is not configured" });
    }
    if (
      !isCronAuthorizationValid(authorizationHeader(req.headers.authorization))
    ) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const query = (req.query ?? {}) as {
      keeper?: string | string[] | undefined;
      probe?: string | string[] | undefined;
    };
    const result = await handleGetKeeperDoctor({
      keeper: query.keeper,
      probe: query.probe,
    });
    if (result.error) {
      req.log.error(result.error, "[keepers] failed to run keeper doctor");
    }
    reply.header("Cache-Control", "no-store");
    return reply.code(result.status).send(result.body);
  });
};
