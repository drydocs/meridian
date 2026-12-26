import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import {
  handleDepositRequest,
  handleWithdrawRequest,
  handleWithdrawAssetsRequest,
  handleAddTrustlineRequest,
  handleSubmitRequest,
  handleSetPausedRequest,
  handleCancelMigrationRequest,
  handleQuoteRequest,
  handleTxStatusRequest,
} from "@meridian/api-core";

// A repeated header arrives as one comma-joined string, which the key check
// rejects, so only a missing header means "no idempotency".
function idempotencyOptions(req: FastifyRequest) {
  const key = req.headers["idempotency-key"];
  return typeof key === "string" ? { idempotencyKey: key } : {};
}

export const txRoute: FastifyPluginAsync = async (app) => {
  app.post("/deposit", async (req, reply) => {
    const result = await handleDepositRequest(
      req.body,
      idempotencyOptions(req)
    );
    if (result.error) {
      req.log.error({ err: result.error }, "[tx/deposit] build failed");
    }
    reply.code(result.status).send(result.body);
  });

  app.post("/withdraw", async (req, reply) => {
    const result = await handleWithdrawRequest(
      req.body,
      idempotencyOptions(req)
    );
    if (result.error) {
      req.log.error({ err: result.error }, "[tx/withdraw] build failed");
    }
    reply.code(result.status).send(result.body);
  });

  app.post("/withdraw-assets", async (req, reply) => {
    const result = await handleWithdrawAssetsRequest(
      req.body,
      idempotencyOptions(req)
    );
    if (result.error) {
      req.log.error({ err: result.error }, "[tx/withdraw-assets] build failed");
    }
    reply.code(result.status).send(result.body);
  });

  app.post("/add-trustline", async (req, reply) => {
    const result = await handleAddTrustlineRequest(
      req.body,
      idempotencyOptions(req)
    );
    if (result.error) {
      req.log.error({ err: result.error }, "[tx/add-trustline] build failed");
    }
    reply.code(result.status).send(result.body);
  });

  app.post("/set-paused", async (req, reply) => {
    const result = await handleSetPausedRequest(
      req.body,
      idempotencyOptions(req)
    );
    if (result.error) {
      req.log.error({ err: result.error }, "[tx/set-paused] build failed");
    }
    reply.code(result.status).send(result.body);
  });

  app.post("/cancel-migration", async (req, reply) => {
    const result = await handleCancelMigrationRequest(
      req.body,
      idempotencyOptions(req)
    );
    if (result.error) {
      req.log.error(
        { err: result.error },
        "[tx/cancel-migration] build failed"
      );
    }
    reply.code(result.status).send(result.body);
  });

  app.post("/submit", async (req, reply) => {
    const result = await handleSubmitRequest(req.body, idempotencyOptions(req));
    if (result.error) {
      req.log.error({ err: result.error }, "[tx/submit] failed");
    }
    reply.code(result.status).send(result.body);
  });

  app.post("/quote", async (req, reply) => {
    const result = await handleQuoteRequest(req.body);
    if (result.error)
      app.log.error({ err: result.error }, "[tx/quote] quote failed");
    reply.code(result.status).send(result.body);
  });

  app.get<{ Params: { hash: string } }>("/:hash", async (req, reply) => {
    const result = await handleTxStatusRequest(req.params.hash);
    if (result.error) {
      req.log.error({ err: result.error }, "[tx/:hash] status lookup failed");
    }
    reply.code(result.status).send(result.body);
  });

  for (const url of [
    "/deposit",
    "/withdraw",
    "/withdraw-assets",
    "/add-trustline",
    "/set-paused",
    "/cancel-migration",
    "/submit",
    "/quote",
  ]) {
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
