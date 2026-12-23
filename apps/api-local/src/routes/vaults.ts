import type { FastifyPluginAsync } from "fastify";
import { KNOWN_POOLS } from "@meridian/stellar-sdk-helpers";
import {
  HISTORY_CACHE_CONTROL,
  handleGetAdminHistory,
  handleGetCoordinatorVaults,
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
      vault?: string | string[];
      vaultId?: string | string[];
      cursor?: string | string[];
    };
    if (query.view === "list") {
      const list = handleGetCoordinatorVaults();
      reply.header("Cache-Control", vaultReadCacheControl());
      return reply.code(list.status).send(list.body);
    }
    if (query.view === "history") {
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
      const history = await handleGetAdminHistory(rawVault, query.cursor);
      if (history.error) {
        req.log.error(history.error, "[vaults] failed to read admin history");
      }
      if (history.status === 200) {
        reply.header("Cache-Control", HISTORY_CACHE_CONTROL);
      }
      return reply.code(history.status).send(history.body);
    }
    if (query.view === "state") {
      if (Array.isArray(query.vault)) {
        return reply.code(400).send({ error: "Invalid vault" });
      }
      const state =
        query.vault !== undefined
          ? await handleGetPublicVaultState(query.vault)
          : await handleGetPublicVaultState();
      if (state.error) {
        req.log.error(state.error, "[vaults] failed to fetch vaults");
      }
      if (state.status === 200) {
        reply.header(
          "Cache-Control",
          "public, s-maxage=10, stale-while-revalidate=30"
        );
      }
      return reply.code(state.status).send(state.body);
    }
    const result = await handleGetVaults();
    if (result.error) {
      req.log.error(result.error, "[vaults] failed to fetch vaults");
    }
    if (result.status === 200) {
      reply.header("Cache-Control", vaultReadCacheControl());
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
