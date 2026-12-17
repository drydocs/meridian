import { afterEach, describe, expect, it, vi } from "vitest";
import type { VercelRequest, VercelResponse } from "@vercel/node";

function fakeReq(method: string, origin?: string): VercelRequest {
  return {
    method,
    headers: origin === undefined ? {} : { origin },
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as VercelRequest;
}

function fakeRes() {
  const headers: Record<string, string> = {};
  const res = {
    headers,
    setHeader(name: string, value: string) {
      headers[name] = value;
    },
    status() {
      return res;
    },
    end() {
      return res;
    },
  };
  return res as typeof res & VercelResponse;
}

async function loadApplyCors(allowedOrigin: string | undefined) {
  vi.resetModules();
  vi.stubEnv("ALLOWED_ORIGIN", allowedOrigin);
  return (await import("../_lib/middleware")).applyCors;
}

afterEach(() => vi.unstubAllEnvs());

describe("applyCors origin allow list", () => {
  it("echoes the request origin when it is on a comma-separated list", async () => {
    const applyCors = await loadApplyCors(
      "http://localhost:3000, https://preview.example"
    );
    for (const origin of ["http://localhost:3000", "https://preview.example"]) {
      const res = fakeRes();
      applyCors(fakeReq("GET", origin), res);
      expect(res.headers["Access-Control-Allow-Origin"]).toBe(origin);
      expect(res.headers["Vary"]).toBe("Origin");
    }
  });

  it("sends no allow-origin header for an origin that is not listed", async () => {
    const applyCors = await loadApplyCors("https://app.example");
    const res = fakeRes();
    applyCors(fakeReq("GET", "https://evil.example"), res);
    expect(res.headers["Access-Control-Allow-Origin"]).toBeUndefined();
    expect(res.headers["Vary"]).toBe("Origin");
  });

  it("sends no allow-origin header when the request has no origin", async () => {
    const applyCors = await loadApplyCors("https://app.example");
    const res = fakeRes();
    applyCors(fakeReq("GET"), res);
    expect(res.headers["Access-Control-Allow-Origin"]).toBeUndefined();
  });

  it("echoes the allowed origin on a preflight", async () => {
    const applyCors = await loadApplyCors("https://app.example");
    const res = fakeRes();
    expect(applyCors(fakeReq("OPTIONS", "https://app.example"), res)).toBe(
      true
    );
    expect(res.headers["Access-Control-Allow-Origin"]).toBe(
      "https://app.example"
    );
  });

  it("allows the default origin when ALLOWED_ORIGIN is unset", async () => {
    const applyCors = await loadApplyCors(undefined);
    const res = fakeRes();
    applyCors(fakeReq("GET", "https://usemeridian.vercel.app"), res);
    expect(res.headers["Access-Control-Allow-Origin"]).toBe(
      "https://usemeridian.vercel.app"
    );
  });

  it("refuses to load with a wildcard origin", async () => {
    await expect(loadApplyCors("https://*.example")).rejects.toThrow(
      "wildcard"
    );
  });
});
