import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { defineHandler } from "../_lib/handler.js";

function fakeReq(method: string): VercelRequest {
  const req = Readable.from([]);
  return Object.assign(req, {
    method,
    headers: {},
    query: {},
    socket: { remoteAddress: "127.0.0.1" },
  }) as unknown as VercelRequest;
}

interface FakeRes {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
  ended: boolean;
}

function fakeRes(): FakeRes & VercelResponse {
  const response: FakeRes = {
    statusCode: 200,
    body: undefined,
    headers: {},
    ended: false,
  };
  return Object.assign(response, {
    status(code: number) {
      response.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      response.body = payload;
      return this;
    },
    send(payload: unknown) {
      response.body = payload;
      return this;
    },
    end() {
      response.ended = true;
      return this;
    },
    setHeader(key: string, value: string) {
      response.headers[key] = value;
      return this;
    },
    getHeader(key: string) {
      return response.headers[key];
    },
  }) as unknown as FakeRes & VercelResponse;
}

function accessLogs(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls
    .map(([line]) => String(line))
    .filter((line) => line.includes('"event":"http.request"'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

afterEach(() => vi.restoreAllMocks());

describe("defineHandler", () => {
  it("answers CORS preflight and logs one access line matching the request id header", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const handler = defineHandler({
      route: "/api/v1/test",
      methods: ["GET"],
      rateLimit: false,
      handler: vi.fn(async () => {}),
    });
    const response = fakeRes();

    await handler(fakeReq("OPTIONS"), response);

    expect(response.statusCode).toBe(204);
    const logs = accessLogs(info);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      route: "/api/v1/test",
      method: "OPTIONS",
      status: 204,
    });
    expect(logs[0]!.requestId).toBe(response.headers["X-Request-ID"]);
  });

  it("rejects other methods with an Allow header and a 405 access line", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const inner = vi.fn(async () => {});
    const handler = defineHandler({
      route: "/api/v1/test",
      methods: ["GET"],
      rateLimit: false,
      handler: inner,
    });
    const response = fakeRes();

    await handler(fakeReq("POST"), response);

    expect(response.statusCode).toBe(405);
    expect(response.headers.Allow).toBe("GET");
    expect(inner).not.toHaveBeenCalled();
    expect(accessLogs(info)[0]).toMatchObject({ method: "POST", status: 405 });
  });

  it("turns a thrown handler error into a 500 without exposing the message", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const handler = defineHandler({
      route: "/api/v1/test",
      methods: ["GET"],
      rateLimit: false,
      handler: async () => {
        throw new Error("upstream secret detail");
      },
    });
    const response = fakeRes();

    await handler(fakeReq("GET"), response);

    expect(response.statusCode).toBe(500);
    expect(JSON.stringify(response.body)).not.toContain("secret detail");
    expect(accessLogs(info)[0]).toMatchObject({ method: "GET", status: 500 });
  });

  it("copies the X-Cache-Status header the handler sets into the access line", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const handler = defineHandler({
      route: "/api/v1/test",
      methods: ["GET"],
      rateLimit: false,
      handler: async (_req, res) => {
        res.setHeader("X-Cache-Status", "hit");
        res.status(200).json({ ok: true });
      },
    });

    await handler(fakeReq("GET"), fakeRes());

    expect(accessLogs(info)[0]).toMatchObject({ status: 200, cache: "hit" });
  });
});
