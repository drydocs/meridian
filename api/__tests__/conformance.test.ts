import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  beforeAll,
  afterAll,
} from "vitest";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { buildApp } from "@meridian/api-local/app";
import type { FastifyInstance } from "fastify";
import type { StellarNetwork } from "@meridian/stellar-sdk-helpers";
import { resetRateLimitForTesting } from "../_lib/middleware.js";
import { assertDocumentedResponse, loadSpec } from "./openapi-spec";
import {
  VaultListResponseSchema,
  VaultDetailResponseSchema,
  PositionsResponseSchema,
  PositionHistoryResponseSchema,
  KeeperHealthResponseSchema,
  VaultStateResponseSchema,
  AdminHistoryResponseSchema,
  SimulatedTransactionResponseSchema,
  TrustlineTransactionResponseSchema,
  QuoteResponseSchema,
  SubmitResponseSchema,
  PublicConfigResponseSchema,
  HealthResponseSchema,
  AdminChallengeResponseSchema,
  AdminVerifyResponseSchema,
  UnsignedTransactionResponseSchema,
} from "@meridian/shared";
import { z } from "zod";

// Deterministic test fixtures for Soroban RPC, ledger data, and vault states
const FIXTURE_PUBLIC_KEY =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const FIXTURE_VAULTS = [
  {
    id: "meridian-usdc",
    name: "Meridian",
    protocol: "meridian",
    asset: "USDC",
    label: "USDC Vault",
    apy: 5.25,
    tvl: 1234567,
    userBalance: 0,
    riskLevel: "safe",
  },
  {
    id: "blend-usdc-fixed",
    name: "Blend Capital",
    protocol: "blend",
    asset: "USDC",
    label: "Fixed Pool",
    apy: 4.8,
    tvl: 543210,
    userBalance: 0,
    riskLevel: "safe",
  },
];

const FIXTURE_POSITIONS = [
  {
    vaultId: "meridian-usdc",
    shares: 1000,
    deposited: 1000,
    earned: 25,
    entryTime: 1700000000,
  },
];

const FIXTURE_HISTORY_SNAPSHOTS = [
  {
    timestamp: Date.parse("2026-11-01T00:00:00.000Z"),
    totalValue: 1000,
    totalEarned: 20,
    vaults: [
      {
        vaultId: "meridian-usdc",
        protocol: "meridian",
        value: 1000,
        earned: 20,
      },
    ],
  },
  {
    timestamp: Date.parse("2026-11-02T00:00:00.000Z"),
    totalValue: 1025,
    totalEarned: 45,
    vaults: [
      {
        vaultId: "meridian-usdc",
        protocol: "meridian",
        value: 1025,
        earned: 45,
      },
    ],
  },
];

const FIXTURE_COORDINATOR_STATE = {
  protocol: "meridian",
  adapterId: "CADAPTER0000000000000000000000000000000000000000000000000001",
  totalShares: 1000,
  totalAssets: 1050,
  paused: false,
};

const FIXTURE_ADMIN_ACTIONS = [
  {
    id: "0000000000000000000000000000000000000000000000000000000000000001-0",
    type: "set_adapter",
    timestamp: "2026-11-18T12:00:00.000Z",
    transactionHash:
      "0000000000000000000000000000000000000000000000000000000000000001",
    sourceAccount: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    summary: "Rebalanced to Blend pool",
    details: {},
  },
];

vi.mock("@meridian/stellar-sdk-helpers", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>();
  return {
    ...actual,
    ContractSimulationError: actual.ContractSimulationError,
    MissingTrustlineError: actual.MissingTrustlineError,
    fetchAllVaults: vi.fn(async () => FIXTURE_VAULTS),
    fetchVaultsWithCache: vi.fn(async () => ({
      vaults: FIXTURE_VAULTS,
      cached: false,
    })),
    selectBestVault: vi.fn(() => FIXTURE_VAULTS[0]),
    isVaultCacheWarm: vi.fn(() => true),
    getLatestLedgerSequence: vi.fn(async () => 1_000_000),
    resolvePositions: vi.fn(async () => FIXTURE_POSITIONS),
    getPositionHistory: vi.fn(async () => FIXTURE_HISTORY_SNAPSHOTS),
    loadPositionSnapshotStore: vi.fn(() => ({ track: vi.fn(async () => {}) })),
    recordPositionSnapshot: vi.fn(async () => true),
    buildDepositTx: vi.fn(async () => ({
      xdr: "AAAA_CONFORMANCE_DEPOSIT_XDR",
      fee: "100",
      simulationResult: "95000000",
    })),
    buildWithdrawTx: vi.fn(async () => ({
      xdr: "AAAA_CONFORMANCE_WITHDRAW_XDR",
      fee: "100",
      simulationResult: "49500000",
    })),
    // Prices the slippage floor when a build request omits its minimum.
    quoteVaultAction: vi.fn(async ({ action }: { action: string }) => ({
      action,
      fee: "0",
      ledger: 1,
      recommendedMinimum: action === "deposit" ? "9.9" : "4.9",
      slippageBps: 50,
    })),
    buildAddTrustlineTx: vi.fn(async () => ({
      xdr: "AAAA_CONFORMANCE_TRUSTLINE_XDR",
    })),
    submitTx: vi.fn(async () => ({
      hash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      status: "SUCCESS",
      ledger: 1000,
    })),
    assertRequiredTrustlines: vi.fn().mockResolvedValue(undefined),
    fetchCoordinatorState: vi.fn(async () => FIXTURE_COORDINATOR_STATE),
    getAdminActionHistoryPage: vi.fn(async () => ({
      actions: FIXTURE_ADMIN_ACTIONS,
      nextCursor: null,
    })),
    loadKeeperHeartbeatStore: vi.fn(() => ({})),
    getKeeperHeartbeat: vi.fn(async () => 1700000000000),
    isKeeperHealthy: vi.fn(() => true),
    KEEPER_SCHEDULE_MS: {
      accrual: 15 * 60_000,
      migration: 60 * 60_000,
      alert: 5 * 60_000,
      snapshot: 60 * 60_000,
      ttl: 24 * 60 * 60_000,
    },
    KNOWN_POOLS: {
      testnet: {
        "meridian-usdc": {
          id: "meridian-usdc",
          name: "Meridian",
          protocol: "meridian",
          label: "USDC Vault",
          contractId:
            "CBOE7JPROCMUKQ4NJWPKCLBBQGHLTGV4X3463DHK4D7KX6KWXGZETAJL",
          assetId: "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU",
          asset: "USDC",
        },
      },
      mainnet: {
        "meridian-usdc": {
          id: "meridian-usdc",
          name: "Meridian",
          protocol: "meridian",
          label: "USDC Vault",
          contractId:
            "CBRAD5MD7CCXNXRLRGTRKG4NNZKR3N643VUEBNJGWB2L6KLZDLFWMXHQ",
          assetId: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
          asset: "USDC",
        },
      },
    },
  };
});

import txHandler from "../v1/tx/[action].js";
import vaultsHandler from "../v1/vaults/index.js";
import vaultDetailHandler from "../v1/vaults/[vaultId].js";
import positionsHandler from "../v1/positions/[publicKey].js";
import positionHistoryHandler from "../v1/positions/[publicKey]/history.js";
import keepersHandler from "../v1/keepers/[action].js";
import adminHandler from "../v1/admin/[resource].js";

interface ConformanceRequest {
  method: "GET" | "POST" | "PUT" | "DELETE" | "OPTIONS";
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  ip?: string;
}

interface NormalizedResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

function normalizeBody(body: unknown): unknown {
  if (body === null || body === undefined) return body;
  if (typeof body !== "object") return body;
  if (Array.isArray(body)) return body.map(normalizeBody);

  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (key === "statusCode" && (body as Record<string, unknown>)["error"]) {
      continue;
    }
    // Each request gets its own ID, so only its presence is compared.
    if (key === "requestId" && typeof value === "string") {
      normalized[key] = "[REQUEST_ID]";
    } else if (
      (key === "updatedAt" || key === "checkedAt") &&
      typeof value === "string" &&
      !isNaN(Date.parse(value))
    ) {
      normalized[key] = "[ISO_TIMESTAMP]";
    } else if (key === "latestLedger" && typeof value === "number") {
      // The ledger is read live from the RPC node (both in the lag and in the
      // cursor-window details), so the two runtimes can observe different
      // ledgers. Only its presence is compared.
      normalized[key] = "[LEDGER]";
    } else {
      normalized[key] = normalizeBody(value);
    }
  }
  return normalized;
}

function parseUrl(rawUrl: string): {
  pathname: string;
  query: Record<string, string | string[]>;
} {
  const [pathname, search] = rawUrl.split("?");
  const query: Record<string, string | string[]> = {};
  if (search) {
    const sp = new URLSearchParams(search);
    for (const [k, v] of sp.entries()) {
      // Vercel hands a repeated parameter to the handler as an array.
      const previous = query[k];
      query[k] = previous === undefined ? v : [...[previous].flat(), v];
    }
  }
  return { pathname: pathname ?? "", query };
}

async function dispatchVercel(
  req: ConformanceRequest
): Promise<NormalizedResponse> {
  const { pathname, query } = parseUrl(req.url);
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let responseBody: unknown = undefined;

  const res: Partial<VercelResponse> = {
    status(code: number) {
      statusCode = code;
      return this as VercelResponse;
    },
    json(data: unknown) {
      responseBody = data;
      return this as VercelResponse;
    },
    send(data: unknown) {
      responseBody = typeof data === "string" ? JSON.parse(data) : data;
      return this as VercelResponse;
    },
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = String(value);
      return this as VercelResponse;
    },
    getHeader(name: string) {
      return headers[name.toLowerCase()];
    },
    end() {
      return this as VercelResponse;
    },
  };

  const reqHeaders: Record<string, string | string[]> = {
    ...(req.headers ?? {}),
    ...(req.ip ? { "x-vercel-forwarded-for": req.ip } : {}),
  };

  const baseReq = {
    method: req.method,
    headers: reqHeaders,
    body: req.body,
    socket: { remoteAddress: req.ip ?? "127.0.0.1" },
  };

  // Dispatch to corresponding Vercel serverless function based on route
  if (pathname === "/api/v1/vaults") {
    await vaultsHandler(
      { ...baseReq, query } as unknown as VercelRequest,
      res as VercelResponse
    );
  } else if (pathname.startsWith("/api/v1/vaults/")) {
    const vaultId = pathname.replace("/api/v1/vaults/", "");
    await vaultDetailHandler(
      { ...baseReq, query: { ...query, vaultId } } as unknown as VercelRequest,
      res as VercelResponse
    );
  } else if (
    pathname.startsWith("/api/v1/positions/") &&
    pathname.endsWith("/history")
  ) {
    const publicKey = pathname
      .replace("/api/v1/positions/", "")
      .replace("/history", "");
    await positionHistoryHandler(
      {
        ...baseReq,
        query: { ...query, publicKey },
      } as unknown as VercelRequest,
      res as VercelResponse
    );
  } else if (pathname.startsWith("/api/v1/positions/")) {
    const publicKey = pathname.replace("/api/v1/positions/", "");
    await positionsHandler(
      {
        ...baseReq,
        query: { ...query, publicKey },
      } as unknown as VercelRequest,
      res as VercelResponse
    );
  } else if (pathname.startsWith("/api/v1/tx/")) {
    const action = pathname.replace("/api/v1/tx/", "");
    await txHandler(
      { ...baseReq, query: { ...query, action } } as unknown as VercelRequest,
      res as VercelResponse
    );
  } else if (pathname.startsWith("/api/v1/keepers/")) {
    const action = pathname.replace("/api/v1/keepers/", "");
    await keepersHandler(
      { ...baseReq, query: { ...query, action } } as unknown as VercelRequest,
      res as VercelResponse
    );
  } else if (pathname.startsWith("/api/v1/admin/")) {
    const resource = pathname.replace("/api/v1/admin/", "");
    await adminHandler(
      { ...baseReq, query: { ...query, resource } } as unknown as VercelRequest,
      res as VercelResponse
    );
  } else {
    statusCode = 404;
    responseBody = { error: "Unknown route" };
  }

  return { status: statusCode, headers, body: responseBody };
}

describe("Cross-Implementation API Conformance Suite (#1298)", () => {
  const openApiSpec = loadSpec();
  let fastifyApp: FastifyInstance;

  beforeAll(async () => {
    fastifyApp = await buildApp({ logger: false, enableRateLimit: true });
    await fastifyApp.ready();
  });

  afterAll(async () => {
    await fastifyApp.close();
  });

  beforeEach(() => {
    resetRateLimitForTesting();
  });

  async function dispatchFastify(
    req: ConformanceRequest
  ): Promise<NormalizedResponse> {
    const injectOptions: {
      method: ConformanceRequest["method"];
      url: string;
      remoteAddress: string;
      headers?: Record<string, string>;
      payload?: Record<string, unknown>;
    } = {
      method: req.method,
      url: req.url,
      remoteAddress: req.ip ?? "127.0.0.1",
    };

    if (req.headers) {
      injectOptions.headers = req.headers;
    }
    if (req.body !== undefined) {
      injectOptions.payload = req.body as Record<string, unknown>;
    }

    const res = await fastifyApp.inject(injectOptions);

    let parsedBody: unknown;
    try {
      parsedBody = res.json();
    } catch {
      parsedBody = res.body;
    }

    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(res.headers)) {
      if (typeof v === "string") headers[k.toLowerCase()] = v;
    }

    return {
      status: res.statusCode,
      headers,
      body: parsedBody,
    };
  }

  /**
   * Assert that a successful response body parses against its Zod schema.
   * This validates that the actual response matches the shared schema definitions.
   */
  function assertSchemaResponse(
    req: ConformanceRequest,
    response: NormalizedResponse
  ): void {
    const label = `${req.method} ${req.url}`;
    let schema: z.ZodSchema | null = null;

    // Map routes to their response schemas
    const path = req.url.split("?")[0] ?? req.url;

    if (path === "/api/v1/vaults" && req.method === "GET") {
      const view = new URL(req.url, "http://localhost").searchParams.get(
        "view"
      );
      if (view === "state") {
        schema = VaultStateResponseSchema;
      } else if (view === "history") {
        schema = AdminHistoryResponseSchema;
      } else {
        schema = VaultListResponseSchema;
      }
    } else if (path.match(/^\/api\/v1\/vaults\/[^/]+$/)) {
      schema = VaultDetailResponseSchema;
    } else if (path.match(/^\/api\/v1\/positions\/[^/]+$/)) {
      schema = PositionsResponseSchema;
    } else if (path.match(/^\/api\/v1\/positions\/[^/]+\/history$/)) {
      schema = PositionHistoryResponseSchema;
    } else if (path === "/api/v1/tx/deposit") {
      schema = SimulatedTransactionResponseSchema;
    } else if (path === "/api/v1/tx/withdraw") {
      schema = SimulatedTransactionResponseSchema;
    } else if (path === "/api/v1/tx/withdraw-assets") {
      schema = SimulatedTransactionResponseSchema;
    } else if (path === "/api/v1/tx/add-trustline") {
      schema = TrustlineTransactionResponseSchema;
    } else if (path === "/api/v1/tx/set-paused") {
      schema = UnsignedTransactionResponseSchema;
    } else if (path === "/api/v1/tx/quote") {
      schema = QuoteResponseSchema;
    } else if (path === "/api/v1/tx/submit") {
      schema = SubmitResponseSchema;
    } else if (path === "/api/v1/keepers/health") {
      schema = KeeperHealthResponseSchema;
    } else if (path === "/api/v1/admin/vault-state") {
      schema = VaultStateResponseSchema;
    } else if (path === "/api/v1/admin/history") {
      schema = AdminHistoryResponseSchema;
    } else if (path === "/api/v1/config") {
      schema = PublicConfigResponseSchema;
    } else if (
      path === "/api/v1/health/live" ||
      path === "/api/v1/health/ready"
    ) {
      schema = HealthResponseSchema;
    } else if (path === "/api/v1/admin/challenge") {
      schema = AdminChallengeResponseSchema;
    } else if (path === "/api/v1/admin/verify") {
      schema = AdminVerifyResponseSchema;
    }
    // Keeper run endpoints (accrue, rebalance, snapshot, alert, plan, doctor)
    // return KeeperRunResponse which is a generic Record<string, unknown>
    // and doesn't have a strict schema.

    if (schema) {
      const result = schema.safeParse(response.body);
      if (!result.success) {
        const zodError: z.ZodError = result.error;
        throw new Error(
          `[Schema Validation Failure] ${label} returned a body that does not match its Zod schema:\n` +
            `  Errors: ${zodError.issues.map((e) => `${e.path.join(".")}: ${e.message}`).join("; ")}\n` +
            `  Body: ${JSON.stringify(response.body)}`
        );
      }
    }
  }

  async function assertConformance(
    req: ConformanceRequest,
    options: {
      checkCacheControl?: boolean;
      checkAllowHeader?: boolean;
      checkSecurityHeaders?: boolean;
      checkRateLimitHeaders?: boolean;
    } = {}
  ): Promise<{ vercel: NormalizedResponse; fastify: NormalizedResponse }> {
    const vercel = await dispatchVercel(req);
    const fastify = await dispatchFastify(req);

    // 1. Assert status parity with explicit surface identification on failure
    if (vercel.status !== fastify.status) {
      throw new Error(
        `[Conformance Failure] Status mismatch on ${req.method} ${req.url}:\n` +
          `  Vercel returned ${vercel.status}\n` +
          `  Fastify returned ${fastify.status}\n` +
          `  Vercel Body: ${JSON.stringify(vercel.body)}\n` +
          `  Fastify Body: ${JSON.stringify(fastify.body)}`
      );
    }

    // 2. Assert Cache-Control parity
    if (options.checkCacheControl !== false) {
      const vCache = vercel.headers["cache-control"];
      const fCache = fastify.headers["cache-control"];
      if (vCache !== fCache) {
        throw new Error(
          `[Conformance Failure] Cache-Control header mismatch on ${req.method} ${req.url}:\n` +
            `  Vercel: "${vCache}"\n` +
            `  Fastify: "${fCache}"`
        );
      }
    }

    // 3. Assert Allow header on 405 Method Not Allowed
    if (options.checkAllowHeader || vercel.status === 405) {
      const vAllow = vercel.headers["allow"];
      const fAllow = fastify.headers["allow"];
      if (vAllow !== fAllow) {
        throw new Error(
          `[Conformance Failure] Allow header mismatch on ${req.method} ${req.url}:\n` +
            `  Vercel: "${vAllow}"\n` +
            `  Fastify: "${fAllow}"`
        );
      }
    }

    // 4. Assert baseline security headers
    if (options.checkSecurityHeaders) {
      for (const header of ["x-content-type-options", "x-frame-options"]) {
        const vVal = vercel.headers[header];
        const fVal = fastify.headers[header];
        if (vVal !== fVal) {
          throw new Error(
            `[Conformance Failure] Security header "${header}" mismatch on ${req.method} ${req.url}:\n` +
              `  Vercel: "${vVal}"\n` +
              `  Fastify: "${fVal}"`
          );
        }
      }
    }

    // 5. Assert rate-limit headers
    if (options.checkRateLimitHeaders) {
      for (const header of ["x-ratelimit-limit", "x-ratelimit-remaining"]) {
        const vVal = vercel.headers[header];
        const fVal = fastify.headers[header];
        if (vVal !== fVal) {
          throw new Error(
            `[Conformance Failure] Rate-limit header "${header}" mismatch on ${req.method} ${req.url}:\n` +
              `  Vercel: "${vVal}"\n` +
              `  Fastify: "${fVal}"`
          );
        }
      }
    }

    // 6. Assert the response is one docs/openapi.yaml documents, with its
    // required body keys
    for (const surface of [vercel, fastify]) {
      assertDocumentedResponse(openApiSpec, req, surface);
    }

    // 7. Assert successful responses parse against Zod schemas
    if (vercel.status === 200 || vercel.status === 202) {
      for (const surface of [vercel, fastify]) {
        assertSchemaResponse(req, surface);
      }
    }

    // 8. Assert body parity
    const normVercel = normalizeBody(vercel.body);
    const normFastify = normalizeBody(fastify.body);
    expect(
      normVercel,
      `[Conformance Failure] Body mismatch on ${req.method} ${req.url}:\n` +
        `  Vercel: ${JSON.stringify(normVercel)}\n` +
        `  Fastify: ${JSON.stringify(normFastify)}`
    ).toEqual(normFastify);

    return { vercel, fastify };
  }

  describe("Route Coverage: Success & Error Cases", () => {
    describe("1. /api/v1/vaults", () => {
      it("success: returns identical vaults list and cache headers", async () => {
        const { vercel, fastify } = await assertConformance(
          { method: "GET", url: "/api/v1/vaults" },
          { checkCacheControl: true, checkSecurityHeaders: true }
        );
        expect(vercel.status).toBe(200);
        expect(fastify.status).toBe(200);
      });

      it("error: returns 405 Method Not Allowed on POST with Allow: GET", async () => {
        const { vercel, fastify } = await assertConformance(
          { method: "POST", url: "/api/v1/vaults" },
          { checkAllowHeader: true }
        );
        expect(vercel.status).toBe(405);
        expect(fastify.status).toBe(405);
        expect(vercel.headers["allow"]).toBe("GET");
      });
    });

    describe("2. /api/v1/vaults/:vaultId", () => {
      it("success: returns identical single vault detail", async () => {
        const { vercel, fastify } = await assertConformance(
          { method: "GET", url: "/api/v1/vaults/meridian-usdc" },
          { checkCacheControl: true }
        );
        expect(vercel.status).toBe(200);
        expect(fastify.status).toBe(200);
      });

      it("error: returns 404 for unrecognized vaultId", async () => {
        const { vercel, fastify } = await assertConformance({
          method: "GET",
          url: "/api/v1/vaults/unknown-vault-id",
        });
        expect(vercel.status).toBe(404);
        expect(fastify.status).toBe(404);
      });
    });

    describe("3. /api/v1/positions/:publicKey", () => {
      it("success: returns identical positions with no-store cache header", async () => {
        const { vercel, fastify } = await assertConformance(
          { method: "GET", url: `/api/v1/positions/${FIXTURE_PUBLIC_KEY}` },
          { checkCacheControl: true }
        );
        expect(vercel.status).toBe(200);
        expect(fastify.status).toBe(200);
        expect(vercel.headers["cache-control"]).toBe("no-store");
      });

      it("error: returns 400 for invalid public key", async () => {
        const { vercel, fastify } = await assertConformance({
          method: "GET",
          url: "/api/v1/positions/invalid-public-key",
        });
        expect(vercel.status).toBe(400);
        expect(fastify.status).toBe(400);
      });

      it("error: returns 503 when every vault read fails", async () => {
        const { resolvePositions } =
          await import("@meridian/stellar-sdk-helpers");
        // One queued mock per surface: each dispatch consumes one read.
        const allVaultsFail = async (
          _publicKey: string,
          _network: StellarNetwork,
          options?: { onVaultError?: (error: unknown) => void }
        ) => {
          options?.onVaultError?.(new Error("vault RPC down"));
          throw new Error("vault RPC down");
        };
        vi.mocked(resolvePositions)
          .mockImplementationOnce(allVaultsFail)
          .mockImplementationOnce(allVaultsFail);
        const { vercel, fastify } = await assertConformance({
          method: "GET",
          url: `/api/v1/positions/${FIXTURE_PUBLIC_KEY}?refresh=true`,
        });
        expect(vercel.status).toBe(503);
        expect(fastify.status).toBe(503);
        expect(vercel.headers["etag"]).toBeUndefined();
        expect(vercel.body).toMatchObject({
          error: {
            code: "SERVICE_UNAVAILABLE",
            message: "Failed to read positions",
          },
        });
      });

      it("partial: returns 200 with incomplete: true and no ETag when some vaults fail", async () => {
        const { resolvePositions } =
          await import("@meridian/stellar-sdk-helpers");
        // One queued mock per surface: each dispatch consumes one read.
        const oneVaultFails = async (
          _publicKey: string,
          _network: StellarNetwork,
          options?: { onVaultError?: (error: unknown) => void }
        ) => {
          options?.onVaultError?.(new Error("vault RPC down"));
          return FIXTURE_POSITIONS;
        };
        vi.mocked(resolvePositions)
          .mockImplementationOnce(oneVaultFails)
          .mockImplementationOnce(oneVaultFails);
        const { vercel, fastify } = await assertConformance({
          method: "GET",
          url: `/api/v1/positions/${FIXTURE_PUBLIC_KEY}?refresh=true`,
        });
        expect(vercel.status).toBe(200);
        expect(fastify.status).toBe(200);
        expect(vercel.headers["etag"]).toBeUndefined();
        expect(fastify.headers["etag"]).toBeUndefined();
        expect(vercel.body).toEqual({
          positions: FIXTURE_POSITIONS,
          incomplete: true,
        });
      });
    });

    describe("4. /api/v1/positions/:publicKey/history", () => {
      it("success: returns identical position history snapshots", async () => {
        const { vercel, fastify } = await assertConformance(
          {
            method: "GET",
            url: `/api/v1/positions/${FIXTURE_PUBLIC_KEY}/history?days=30`,
          },
          { checkCacheControl: true }
        );
        expect(vercel.status).toBe(200);
        expect(fastify.status).toBe(200);
        expect(vercel.headers["cache-control"]).toBe("no-store");
      });

      it("error: returns 400 for negative or invalid days parameter", async () => {
        const { vercel, fastify } = await assertConformance({
          method: "GET",
          url: `/api/v1/positions/${FIXTURE_PUBLIC_KEY}/history?days=-5`,
        });
        expect(vercel.status).toBe(400);
        expect(fastify.status).toBe(400);
      });
    });

    describe("5. /api/v1/tx/deposit", () => {
      it("success: returns built deposit transaction XDR and fee", async () => {
        const payload = {
          walletAddress: FIXTURE_PUBLIC_KEY,
          vaultId: "meridian-usdc",
          amount: "100.5",
          riskAcknowledged: true,
        };
        const { vercel, fastify } = await assertConformance({
          method: "POST",
          url: "/api/v1/tx/deposit",
          body: payload,
        });
        expect(vercel.status).toBe(200);
        expect(fastify.status).toBe(200);
      });

      it("error: returns 400 when required payload parameters are missing", async () => {
        const { vercel, fastify } = await assertConformance({
          method: "POST",
          url: "/api/v1/tx/deposit",
          body: { amount: "100" }, // missing walletAddress and riskAcknowledged
        });
        expect(vercel.status).toBe(400);
        expect(fastify.status).toBe(400);
      });
    });

    describe("6. /api/v1/tx/withdraw", () => {
      it("success: returns built withdraw transaction XDR and fee", async () => {
        const payload = {
          walletAddress: FIXTURE_PUBLIC_KEY,
          vaultId: "meridian-usdc",
          shares: "50",
        };
        const { vercel, fastify } = await assertConformance({
          method: "POST",
          url: "/api/v1/tx/withdraw",
          body: payload,
        });
        expect(vercel.status).toBe(200);
        expect(fastify.status).toBe(200);
      });

      it("error: returns 400 for non-numeric withdraw amount", async () => {
        const payload = {
          walletAddress: FIXTURE_PUBLIC_KEY,
          vaultId: "meridian-usdc",
          shares: "not-a-number",
        };
        const { vercel, fastify } = await assertConformance({
          method: "POST",
          url: "/api/v1/tx/withdraw",
          body: payload,
        });
        expect(vercel.status).toBe(400);
        expect(fastify.status).toBe(400);
      });
    });

    describe("7. /api/v1/tx/add-trustline", () => {
      it("success: returns built trustline transaction XDR", async () => {
        const payload = {
          walletAddress: FIXTURE_PUBLIC_KEY,
        };
        const { vercel, fastify } = await assertConformance({
          method: "POST",
          url: "/api/v1/tx/add-trustline",
          body: payload,
        });
        expect(vercel.status).toBe(200);
        expect(fastify.status).toBe(200);
      });

      it("error: returns 400 when asset parameter is missing", async () => {
        const { vercel, fastify } = await assertConformance({
          method: "POST",
          url: "/api/v1/tx/add-trustline",
          body: { walletAddress: "invalid-address" },
        });
        expect(vercel.status).toBe(400);
        expect(fastify.status).toBe(400);
      });
    });

    describe("8. /api/v1/tx/submit", () => {
      it("success: returns transaction hash on successful submission", async () => {
        const payload = {
          xdr: "AAAA_SIGNED_TRANSACTION_ENVELOPE_XDR",
        };
        const { vercel, fastify } = await assertConformance({
          method: "POST",
          url: "/api/v1/tx/submit",
          body: payload,
        });
        expect(vercel.status).toBe(200);
        expect(fastify.status).toBe(200);
      });

      it("error: returns 400 when signedXdr is missing", async () => {
        const { vercel, fastify } = await assertConformance({
          method: "POST",
          url: "/api/v1/tx/submit",
          body: {},
        });
        expect(vercel.status).toBe(400);
        expect(fastify.status).toBe(400);
      });
    });

    describe("9. /api/v1/keepers/health", () => {
      it("success: returns keeper health report with no-store header", async () => {
        const { vercel, fastify } = await assertConformance(
          { method: "GET", url: "/api/v1/keepers/health" },
          { checkCacheControl: true }
        );
        expect(vercel.status).toBe(200);
        expect(fastify.status).toBe(200);
        expect(vercel.headers["cache-control"]).toBe("no-store");
      });
    });

    describe("9b. /api/v1/keepers/doctor", () => {
      it("validation: returns 400 for an unknown keeper name on both surfaces", async () => {
        const { vercel, fastify } = await assertConformance({
          method: "GET",
          url: "/api/v1/keepers/doctor?keeper=unknown",
        });
        expect(vercel.status).toBe(400);
        expect(fastify.status).toBe(400);
      });

      it("alert target: returns 200 or 503 with no-store header and never leaks secrets", async () => {
        const secret = "super-secret-webhook-key-987654321";
        const prevSecret = process.env.MERIDIAN_ALERT_WEBHOOK_SECRET;
        const prevUrl = process.env.MERIDIAN_ALERT_WEBHOOK_URL;
        process.env.MERIDIAN_ALERT_WEBHOOK_SECRET = secret;
        delete process.env.MERIDIAN_ALERT_WEBHOOK_URL;
        try {
          const { vercel, fastify } = await assertConformance(
            { method: "GET", url: "/api/v1/keepers/doctor?keeper=alert" },
            { checkCacheControl: true }
          );
          expect([200, 503]).toContain(vercel.status);
          expect(fastify.status).toBe(vercel.status);
          expect(vercel.headers["cache-control"]).toBe("no-store");
          expect(JSON.stringify(vercel.body)).not.toContain(secret);
          expect(JSON.stringify(fastify.body)).not.toContain(secret);
        } finally {
          if (prevSecret === undefined) {
            delete process.env.MERIDIAN_ALERT_WEBHOOK_SECRET;
          } else {
            process.env.MERIDIAN_ALERT_WEBHOOK_SECRET = prevSecret;
          }
          if (prevUrl === undefined) {
            delete process.env.MERIDIAN_ALERT_WEBHOOK_URL;
          } else {
            process.env.MERIDIAN_ALERT_WEBHOOK_URL = prevUrl;
          }
        }
      });
    });

    describe("10. /api/v1/admin/vault-state", () => {
      it("rejects unauthenticated access with no-store header", async () => {
        const { vercel, fastify } = await assertConformance(
          { method: "GET", url: "/api/v1/admin/vault-state" },
          { checkCacheControl: true }
        );
        expect(vercel.status).toBe(401);
        expect(fastify.status).toBe(401);
        expect(vercel.headers["cache-control"]).toBe("no-store");
      });

      it("error: returns 405 Method Not Allowed on POST with Allow: GET", async () => {
        const { vercel, fastify } = await assertConformance(
          { method: "POST", url: "/api/v1/admin/vault-state" },
          { checkAllowHeader: true }
        );
        expect(vercel.status).toBe(405);
        expect(fastify.status).toBe(405);
      });
    });

    describe("11. /api/v1/admin/history", () => {
      it("rejects unauthenticated access with no-store header", async () => {
        const { vercel, fastify } = await assertConformance(
          {
            method: "GET",
            url: "/api/v1/admin/history?vaultId=meridian-usdc",
          },
          { checkCacheControl: true }
        );
        expect(vercel.status).toBe(401);
        expect(fastify.status).toBe(401);
        expect(vercel.headers["cache-control"]).toBe("no-store");
      });

      it("error: returns 400 when vaultId query parameter is omitted", async () => {
        const { vercel, fastify } = await assertConformance({
          method: "GET",
          url: "/api/v1/admin/history",
        });
        expect(vercel.status).toBe(400);
        expect(fastify.status).toBe(400);
      });

      it("error: returns 400 when the cursor parameter is repeated", async () => {
        const { vercel, fastify } = await assertConformance({
          method: "GET",
          url: "/api/v1/admin/history?vaultId=meridian-usdc&cursor=a&cursor=b",
        });
        expect(vercel.status).toBe(400);
        expect(fastify.status).toBe(400);
      });
    });
  });

  describe("Public admin views on /api/v1/vaults", () => {
    it("view=state: serves the coordinator vault state with the edge cache header", async () => {
      const { vercel, fastify } = await assertConformance(
        { method: "GET", url: "/api/v1/vaults?view=state" },
        { checkCacheControl: true }
      );
      expect(vercel.status).toBe(200);
      expect(fastify.status).toBe(200);
      expect(vercel.headers["cache-control"]).toBe(
        "public, s-maxage=10, stale-while-revalidate=30"
      );
    });

    it("view=history: returns the next cursor slot on every page without a session", async () => {
      const { vercel, fastify } = await assertConformance(
        {
          method: "GET",
          url: "/api/v1/vaults?view=history&vaultId=meridian-usdc&cursor=abc",
        },
        { checkCacheControl: true }
      );
      expect(vercel.status).toBe(200);
      expect(fastify.status).toBe(200);
      expect(vercel.body).toHaveProperty("nextCursor", null);
      expect(vercel.headers["cache-control"]).toBe(
        "public, s-maxage=30, stale-while-revalidate=120"
      );
    });

    it("view=history: returns 400 when vaultId is omitted", async () => {
      const { vercel, fastify } = await assertConformance({
        method: "GET",
        url: "/api/v1/vaults?view=history",
      });
      expect(vercel.status).toBe(400);
      expect(fastify.status).toBe(400);
    });

    it("view=history: returns 400 when the cursor parameter is repeated", async () => {
      const { vercel, fastify } = await assertConformance({
        method: "GET",
        url: "/api/v1/vaults?view=history&vaultId=meridian-usdc&cursor=a&cursor=b",
      });
      expect(vercel.status).toBe(400);
      expect(fastify.status).toBe(400);
    });
  });

  describe("Admin sign-in routes", () => {
    it("challenge: returns 400 when the address is missing", async () => {
      const { vercel, fastify } = await assertConformance({
        method: "POST",
        url: "/api/v1/admin/challenge",
        body: {},
      });
      expect(vercel.status).toBe(400);
      expect(fastify.status).toBe(400);
    });

    it("verify: returns 400 when a field is missing", async () => {
      const { vercel, fastify } = await assertConformance({
        method: "POST",
        url: "/api/v1/admin/verify",
        body: { address: "G" },
      });
      expect(vercel.status).toBe(400);
      expect(fastify.status).toBe(400);
    });

    it.each(["challenge", "verify"])("%s: returns 405 on GET", async (name) => {
      const { vercel, fastify } = await assertConformance({
        method: "GET",
        url: `/api/v1/admin/${name}`,
      });
      expect(vercel.status).toBe(405);
      expect(fastify.status).toBe(405);
    });
  });

  describe("Parity: Idempotency", () => {
    it("read idempotency: repeated identical requests yield identical normalized responses", async () => {
      const req: ConformanceRequest = {
        method: "GET",
        url: "/api/v1/vaults",
      };

      const first = await assertConformance(req);
      const second = await assertConformance(req);

      expect(normalizeBody(first.vercel.body)).toEqual(
        normalizeBody(second.vercel.body)
      );
      expect(normalizeBody(first.fastify.body)).toEqual(
        normalizeBody(second.fastify.body)
      );
    });

    it("write idempotency: repeated transaction build yields identical simulation results", async () => {
      const req: ConformanceRequest = {
        method: "POST",
        url: "/api/v1/tx/deposit",
        body: {
          publicKey: FIXTURE_PUBLIC_KEY,
          vaultId: "meridian-usdc",
          amount: "250.00",
        },
      };

      const first = await assertConformance(req);
      const second = await assertConformance(req);

      expect(normalizeBody(first.vercel.body)).toEqual(
        normalizeBody(second.vercel.body)
      );
      expect(normalizeBody(first.fastify.body)).toEqual(
        normalizeBody(second.fastify.body)
      );
    });
  });

  describe("Parity: Rate Limiting & Rate-Limit Headers", () => {
    it("both surfaces emit identical rate limit headers on normal requests", async () => {
      const testIp = "192.168.1.100";
      const { vercel, fastify } = await assertConformance(
        { method: "GET", url: "/api/v1/vaults", ip: testIp },
        { checkRateLimitHeaders: true }
      );

      expect(vercel.headers["x-ratelimit-limit"]).toBe("100");
      expect(fastify.headers["x-ratelimit-limit"]).toBe("100");
    });

    it("both surfaces return 429 with identical error payload and retry-after when limit exceeded", async () => {
      const burstIp = "192.168.1.200";

      // Exhaust 100 requests on both surfaces
      for (let i = 0; i < 100; i++) {
        await dispatchVercel({
          method: "GET",
          url: "/api/v1/vaults",
          ip: burstIp,
        });
        await dispatchFastify({
          method: "GET",
          url: "/api/v1/vaults",
          ip: burstIp,
        });
      }

      // 101st request should be rate-limited on both surfaces
      const { vercel, fastify } = await assertConformance({
        method: "GET",
        url: "/api/v1/vaults",
        ip: burstIp,
      });

      expect(vercel.status).toBe(429);
      expect(fastify.status).toBe(429);
      const rateLimited = {
        error: {
          code: "RATE_LIMITED",
          message: "Too many requests. Try again in a minute.",
          requestId: "[REQUEST_ID]",
        },
      };
      expect(normalizeBody(vercel.body)).toEqual(rateLimited);
      expect(normalizeBody(fastify.body)).toEqual(rateLimited);
      expect(vercel.headers["retry-after"]).toBe("60");
      expect(fastify.headers["retry-after"]).toBe("60");
    });
  });
});
