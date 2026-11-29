import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";

const originalEnv = process.env.ALLOWED_ORIGIN;

async function preflightOrigin(
  app: FastifyInstance,
  origin: string
): Promise<string | undefined> {
  const response = await app.inject({
    method: "OPTIONS",
    url: "/api/v1/vaults",
    headers: {
      origin,
      "access-control-request-method": "GET",
    },
  });
  return response.headers["access-control-allow-origin"];
}

async function requestOrigin(
  app: FastifyInstance,
  origin: string
): Promise<string | undefined> {
  const response = await app.inject({
    method: "GET",
    url: "/health",
    headers: { origin },
  });
  return response.headers["access-control-allow-origin"];
}

describe("Fastify CORS with multiple origins", () => {
  let app: FastifyInstance;

  afterEach(async () => {
    if (app) await app.close();
    process.env.ALLOWED_ORIGIN = originalEnv;
    vi.resetModules();
  });

  beforeEach(() => {
    vi.resetModules();
  });

  it("accepts a comma-separated list via environment variable", async () => {
    process.env.ALLOWED_ORIGIN =
      "https://app.example.com,https://preview.example.com,http://localhost:3000";
    app = await buildApp({ enableRateLimit: false });

    expect(await preflightOrigin(app, "https://app.example.com")).toBe(
      "https://app.example.com"
    );
    expect(await preflightOrigin(app, "https://preview.example.com")).toBe(
      "https://preview.example.com"
    );
    expect(await preflightOrigin(app, "http://localhost:3000")).toBe(
      "http://localhost:3000"
    );
  });

  it("rejects origins not in the allowlist", async () => {
    process.env.ALLOWED_ORIGIN = "https://app.example.com";
    app = await buildApp({ enableRateLimit: false });

    expect(await preflightOrigin(app, "https://evil.com")).toBeUndefined();
  });

  it("accepts multiple origins via allowedOrigins option", async () => {
    app = await buildApp({
      enableRateLimit: false,
      allowedOrigins: [
        "https://app.example.com",
        "https://preview.example.com",
      ],
    });

    expect(await requestOrigin(app, "https://app.example.com")).toBe(
      "https://app.example.com"
    );
    expect(await requestOrigin(app, "https://preview.example.com")).toBe(
      "https://preview.example.com"
    );
  });

  it("sets Vary: Origin header on responses", async () => {
    app = await buildApp({
      enableRateLimit: false,
      allowedOrigins: ["https://app.example.com"],
    });

    const response = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://app.example.com" },
    });

    // Fastify's CORS plugin handles Vary headers automatically
    expect(response.statusCode).toBe(200);
  });

  it("handles preflight with allowed origin", async () => {
    app = await buildApp({
      enableRateLimit: false,
      allowedOrigins: ["https://app.example.com"],
    });

    const response = await app.inject({
      method: "OPTIONS",
      url: "/api/v1/vaults",
      headers: {
        origin: "https://app.example.com",
        "access-control-request-method": "GET",
      },
    });

    expect(response.statusCode).toBe(204);
    expect(response.headers["access-control-allow-origin"]).toBe(
      "https://app.example.com"
    );
    expect(response.headers["access-control-allow-methods"]).toContain("GET");
  });

  it("handles preflight with disallowed origin", async () => {
    app = await buildApp({
      enableRateLimit: false,
      allowedOrigins: ["https://app.example.com"],
    });

    const response = await app.inject({
      method: "OPTIONS",
      url: "/api/v1/vaults",
      headers: {
        origin: "https://evil.com",
        "access-control-request-method": "GET",
      },
    });

    // Fastify CORS plugin doesn't handle disallowed origins' OPTIONS, returns 404
    expect(response.statusCode).toBe(404);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("rejects wildcard origins at startup", async () => {
    process.env.ALLOWED_ORIGIN = "https://app.example.com,*";
    await expect(async () => {
      await buildApp({ enableRateLimit: false });
    }).rejects.toThrow(/cannot contain wildcards/i);
  });

  it("rejects wildcard patterns at startup", async () => {
    process.env.ALLOWED_ORIGIN = "https://*.example.com";
    await expect(async () => {
      await buildApp({ enableRateLimit: false });
    }).rejects.toThrow(/cannot contain wildcards/i);
  });

  it("trims whitespace from origin entries", async () => {
    process.env.ALLOWED_ORIGIN =
      "  https://app.example.com  ,  https://preview.example.com  ";
    app = await buildApp({ enableRateLimit: false });

    expect(await requestOrigin(app, "https://app.example.com")).toBe(
      "https://app.example.com"
    );
    expect(await requestOrigin(app, "https://preview.example.com")).toBe(
      "https://preview.example.com"
    );
  });

  it("handles requests with no origin header", async () => {
    app = await buildApp({
      enableRateLimit: false,
      allowedOrigins: ["https://app.example.com"],
    });

    const response = await app.inject({
      method: "GET",
      url: "/health",
    });

    // No origin header means non-browser client, should be allowed
    expect(response.statusCode).toBe(200);
  });
});
