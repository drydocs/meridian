import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { VercelRequest, VercelResponse } from "@vercel/node";

// Mock environment before importing middleware
const originalEnv = process.env.ALLOWED_ORIGIN;

function fakeReq(
  method: string,
  headers: Record<string, string> = {}
): VercelRequest {
  return {
    method,
    headers,
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as VercelRequest;
}

interface FakeRes {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
  ended: boolean;
}

function fakeRes(): FakeRes & VercelResponse {
  const r: FakeRes = {
    statusCode: 200,
    body: undefined,
    headers: {},
    ended: false,
  };
  return Object.assign(r, {
    status(code: number) {
      r.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      r.body = payload;
      return this;
    },
    end() {
      r.ended = true;
      return this;
    },
    setHeader(k: string, v: string) {
      r.headers[k] = v;
    },
  }) as unknown as FakeRes & VercelResponse;
}

describe("applyCors with multiple origins", () => {
  beforeEach(() => {
    // Clear module cache to reload middleware with new env
    vi.resetModules();
  });

  afterEach(() => {
    process.env.ALLOWED_ORIGIN = originalEnv;
    vi.resetModules();
  });

  it("accepts a comma-separated list of origins", async () => {
    process.env.ALLOWED_ORIGIN =
      "https://app.example.com,https://preview.example.com,http://localhost:3000";
    const { applyCors } = await import("../_lib/middleware.js");

    const allowedOrigins = [
      "https://app.example.com",
      "https://preview.example.com",
      "http://localhost:3000",
    ];

    for (const origin of allowedOrigins) {
      const req = fakeReq("GET", { origin });
      const res = fakeRes();
      applyCors(req, res);
      expect(res.headers["Access-Control-Allow-Origin"]).toBe(origin);
      expect(res.headers["Vary"]).toBe("Origin");
    }
  });

  it("rejects origins not in the allowlist", async () => {
    process.env.ALLOWED_ORIGIN =
      "https://app.example.com,https://preview.example.com";
    const { applyCors } = await import("../_lib/middleware.js");

    const req = fakeReq("GET", { origin: "https://evil.com" });
    const res = fakeRes();
    applyCors(req, res);
    expect(res.headers["Access-Control-Allow-Origin"]).toBeUndefined();
    expect(res.headers["Vary"]).toBe("Origin");
  });

  it("always sets Vary: Origin header", async () => {
    process.env.ALLOWED_ORIGIN = "https://app.example.com";
    const { applyCors } = await import("../_lib/middleware.js");

    const req = fakeReq("GET", { origin: "https://app.example.com" });
    const res = fakeRes();
    applyCors(req, res);
    expect(res.headers["Vary"]).toBe("Origin");
  });

  it("handles preflight OPTIONS with allowed origin", async () => {
    process.env.ALLOWED_ORIGIN =
      "https://app.example.com,https://preview.example.com";
    const { applyCors } = await import("../_lib/middleware.js");

    const req = fakeReq("OPTIONS", { origin: "https://app.example.com" });
    const res = fakeRes();
    const handled = applyCors(req, res);
    expect(handled).toBe(true);
    expect(res.statusCode).toBe(204);
    expect(res.ended).toBe(true);
    expect(res.headers["Access-Control-Allow-Origin"]).toBe(
      "https://app.example.com"
    );
    expect(res.headers["Access-Control-Allow-Methods"]).toContain("GET");
    expect(res.headers["Access-Control-Allow-Headers"]).toContain(
      "Content-Type"
    );
    expect(res.headers["Vary"]).toBe("Origin");
  });

  it("handles preflight OPTIONS with disallowed origin", async () => {
    process.env.ALLOWED_ORIGIN = "https://app.example.com";
    const { applyCors } = await import("../_lib/middleware.js");

    const req = fakeReq("OPTIONS", { origin: "https://evil.com" });
    const res = fakeRes();
    const handled = applyCors(req, res);
    expect(handled).toBe(true);
    expect(res.statusCode).toBe(204);
    expect(res.ended).toBe(true);
    expect(res.headers["Access-Control-Allow-Origin"]).toBeUndefined();
    expect(res.headers["Vary"]).toBe("Origin");
  });

  it("trims whitespace from origin entries", async () => {
    process.env.ALLOWED_ORIGIN =
      "  https://app.example.com  ,  https://preview.example.com  ";
    const { applyCors } = await import("../_lib/middleware.js");

    const req = fakeReq("GET", { origin: "https://app.example.com" });
    const res = fakeRes();
    applyCors(req, res);
    expect(res.headers["Access-Control-Allow-Origin"]).toBe(
      "https://app.example.com"
    );
  });

  it("rejects wildcard origins at startup", async () => {
    process.env.ALLOWED_ORIGIN = "https://app.example.com,*";
    await expect(async () => {
      await import("../_lib/middleware.js");
    }).rejects.toThrow(/cannot contain wildcards/i);
  });

  it("rejects wildcard patterns at startup", async () => {
    process.env.ALLOWED_ORIGIN = "https://*.example.com";
    await expect(async () => {
      await import("../_lib/middleware.js");
    }).rejects.toThrow(/cannot contain wildcards/i);
  });

  it("requires at least one origin", async () => {
    process.env.ALLOWED_ORIGIN = "";
    await expect(async () => {
      await import("../_lib/middleware.js");
    }).rejects.toThrow(/must contain at least one origin/i);
  });

  it("filters out empty entries from comma-separated list", async () => {
    process.env.ALLOWED_ORIGIN =
      "https://app.example.com,,https://preview.example.com";
    const { applyCors } = await import("../_lib/middleware.js");

    const req1 = fakeReq("GET", { origin: "https://app.example.com" });
    const res1 = fakeRes();
    applyCors(req1, res1);
    expect(res1.headers["Access-Control-Allow-Origin"]).toBe(
      "https://app.example.com"
    );

    const req2 = fakeReq("GET", { origin: "https://preview.example.com" });
    const res2 = fakeRes();
    applyCors(req2, res2);
    expect(res2.headers["Access-Control-Allow-Origin"]).toBe(
      "https://preview.example.com"
    );
  });

  it("handles request with no origin header", async () => {
    process.env.ALLOWED_ORIGIN = "https://app.example.com";
    const { applyCors } = await import("../_lib/middleware.js");

    const req = fakeReq("GET", {});
    const res = fakeRes();
    applyCors(req, res);
    expect(res.headers["Access-Control-Allow-Origin"]).toBeUndefined();
    expect(res.headers["Vary"]).toBe("Origin");
  });
});
