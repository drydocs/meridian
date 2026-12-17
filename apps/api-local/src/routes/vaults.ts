import type { FastifyPluginAsync } from "fastify";
import { KNOWN_POOLS } from "@meridian/stellar-sdk-helpers";
import {
  HISTORY_CACHE_CONTROL,
  handleGetAdminHistory,
  handleGetPublicVaultState,
  handleGetVaults,
  handleGetVaultById,
  handleGetVaultEvents,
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
      fromLedger?: string | string[];
      limit?: string | string[];
      account?: string | string[];
      type?: string | string[];
    };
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
    if (query.view === "events") {
      if (!query.vaultId) {
        return reply.code(400).send({ error: "vaultId is required" });
      }
      if (Array.isArray(query.cursor)) {
        return reply
          .code(400)
          .send({ error: "Invalid cursor", vaultId: query.vaultId });
      }
      if (Array.isArray(query.fromLedger)) {
        return reply
          .code(400)
          .send({ error: "Invalid fromLedger", vaultId: query.vaultId });
      }
      const fromLedger = query.fromLedger
        ? parseInt(query.fromLedger, 10)
        : undefined;
      if (fromLedger !== undefined && (!Number.isSafeInteger(fromLedger) || fromLedger < 0)) {
        return reply
          .code(400)
          .send({ error: "fromLedger must be a non-negative integer", vaultId: query.vaultId });
      }
      if (Array.isArray(query.limit)) {
        return reply
          .code(400)
          .send({ error: "Invalid limit", vaultId: query.vaultId });
      }
      const limit = query.limit ? parseInt(query.limit, 10) : undefined;
      if (Array.isArray(query.account)) {
        return reply
          .code(400)
          .send({ error: "Invalid account", vaultId: query.vaultId });
      }
      const account = query.account ?? undefined;
      if (Array.isArray(query.type)) {
        return reply
          .code(400)
          .send({ error: "Invalid type", vaultId: query.vaultId });
      }
      const type = query.type ?? undefined;
      const cursor = query.cursor ?? undefined;

      const events = await handleGetVaultEvents({
        vaultId: query.vaultId,
        fromLedger,
        limit,
        account,
        type,
        cursor,
      });
      if (events.error) {
        req.log.error(events.error, "[vaults] failed to fetch vault events");
      }
      if (events.status === 200) {
        reply.header("Cache-Control", "public, s-maxage=30, stale-while-revalidate=120");
      }
      return reply.code(events.status).send(events.body);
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
