import type { FastifyPluginAsync } from "fastify";
import { KNOWN_POOLS } from "@meridian/stellar-sdk-helpers";
import {
  HISTORY_CACHE_CONTROL,
  handleGetVaultEvents,
  handleGetAdminHistory,
  handleGetPublicVaultState,
  handleGetVaults,
  handleGetVaultById,
  vaultReadCacheControl,
} from "@meridian/api-core";

const KNOWN_VAULT_IDS = new Set(
  [
    ...Object.values(KNOWN_POOLS.mainnet),
    ...Object.values(KNOWN_POOLS.testnet),
  ].map((pool) => pool.id)
);

export const vaultsRoute: FastifyPluginAsync = async (app) => {
  app.get("/", async (req, reply) => {
    const query = req.query as {
      view?: string;
      vaultId?: string;
      cursor?: string | string[];
      beforeLedger?: string | string[];
      cursor?: string | string[];
    };
    if (query.view === "events") {
      if (!query.vaultId) {
        return reply.code(400).send({ error: "vaultId is required" });
      }
      if (Array.isArray(query.beforeLedger)) {
        return reply
          .code(400)
          .send({ error: "Invalid beforeLedger", vaultId: query.vaultId });
      }
      if (Array.isArray(query.cursor)) {
        return reply
          .code(400)
          .send({ error: "Invalid cursor", vaultId: query.vaultId });
      }
      const events = await handleGetVaultEvents(
        query.vaultId,
        query.beforeLedger,
        query.cursor
      );
      if (events.error) {
        req.log.error(events.error, "[vaults] failed to read vault events");
      }
      return reply.code(events.status).send(events.body);
    }
    if (query.view === "history") {
      if (!query.vaultId) {
        return reply.code(400).send({ error: "vaultId is required" });
      }
      if (Array.isArray(query.cursor)) {
        return reply
          .code(400)
          .send({ error: "Invalid cursor", vaultId: query.vaultId });
      }
      const history = await handleGetAdminHistory(query.vaultId, query.cursor);
      if (history.error) {
        req.log.error(history.error, "[vaults] failed to read admin history");
      }
      if (history.status === 200) {
        reply.header("Cache-Control", HISTORY_CACHE_CONTROL);
      }
      return reply.code(history.status).send(history.body);
    }
    const result =
      query.view === "state"
        ? await handleGetPublicVaultState()
        : await handleGetVaults();
    if (result.error) {
      req.log.error(result.error, "[vaults] failed to fetch vaults");
    }
    if (result.status === 200) {
      reply.header(
        "Cache-Control",
        query.view === "state"
          ? "public, s-maxage=10, stale-while-revalidate=30"
          : vaultReadCacheControl()
      );
    }
    return reply.code(result.status).send(result.body);
  });

  app.get("/:vaultId", async (req, reply) => {
    const { vaultId } = req.params as { vaultId: string };
    if (!KNOWN_VAULT_IDS.has(vaultId))
      return reply.code(404).send({ error: "vault not found", vaultId });
    const result = await handleGetVaultById(vaultId);
    if (result.error) {
      req.log.error(result.error, "[vaults] failed to fetch vault by id");
    }
    if (result.status === 200) {
      reply.header("Cache-Control", vaultReadCacheControl());
    }
    return reply.code(result.status).send(result.body);
  });

  app.route({
    method: ["POST", "PUT", "PATCH", "DELETE"],
    url: "/",
    handler: async (_req, reply) =>
      reply
        .code(405)
        .header("Allow", "GET")
        .send({ error: "Method not allowed" }),
  });

  app.route({
    method: ["POST", "PUT", "PATCH", "DELETE"],
    url: "/:vaultId",
    handler: async (_req, reply) =>
      reply
        .code(405)
        .header("Allow", "GET")
        .send({ error: "Method not allowed" }),
  });
};
