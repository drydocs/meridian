/**
 * Table-driven HTTP boundary tests for every public API route across both the
 * Vercel serverless handlers (`api/v1/`) and the local Fastify server
 * (`apps/api-local/`).
 *
 * Covers an unsupported HTTP method, a missing Content-Type, a wrong
 * Content-Type, and a valid request for each route, asserting status codes,
 * `Allow` headers, and the shared `{ error: { code, message, requestId } }`
 * envelope. Any behavioural difference between Vercel and Fastify is asserted
 * explicitly.
 *
 * Malformed JSON and body schema validation are fuzzed by
 * `packages/api-core/src/request-fuzz.test.ts` and are not duplicated here.
 */

import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import type { FastifyInstance } from "fastify";
import { buildApp } from "@meridian/api-local/app";
import { resetRateLimitForTesting } from "../_lib/middleware.js";

const FIXTURE_KEYPAIR = Keypair.random();
const FIXTURE_PUBLIC_KEY = FIXTURE_KEYPAIR.publicKey();
const FIXTURE_SESSION_SECRET = "0123456789abcdef0123456789abcdef";

const FIXTURE_VAULTS = [
  {
    id: "meridian-usdc",
    name: "Meridian",
    protocol: "meridian",
    label: "USDC Vault",
    apy: 5.25,
    tvl: 1234567,
    userBalance: 0,
    riskLevel: "safe",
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
    checkSorobanRpcHealth: vi.fn(async () => ({ latestLedger: 1_000_000 })),
    checkUpstashRedisHealth: vi.fn(async () => undefined),
    checkPositionSnapshotStoreHealth: vi.fn(async () => ({
      mode: "in-memory" as const,
      trackedUsers: 0,
    })),
    resolvePositions: vi.fn(async () => ({
      positions: [
        {
          vaultId: "meridian-usdc",
          shares: 1000,
          deposited: 1000,
          earned: 25,
          entryTime: 1700000000,
        },
      ],
      failedVaults: [],
    })),
    getPositionHistory: vi.fn(async () => [
      { timestamp: "2026-11-01T00:00:00.000Z", totalUsd: 1000 },
    ]),
    loadPositionSnapshotStore: vi.fn(() => ({ track: vi.fn(async () => {}) })),
    recordPositionSnapshot: vi.fn(async () => true),
    buildDepositTx: vi.fn(async () => ({
      xdr: "AAAA_DEPOSIT_XDR",
      fee: "100",
      simulationResult: "95000000",
    })),
    buildWithdrawTx: vi.fn(async () => ({
      xdr: "AAAA_WITHDRAW_XDR",
      fee: "100",
      simulationResult: "49500000",
    })),
    buildWithdrawAssetsTx: vi.fn(async () => ({
      xdr: "AAAA_WITHDRAW_ASSETS_XDR",
      fee: "100",
      simulationResult: "50000000",
    })),
    buildAddTrustlineTx: vi.fn(async () => ({
      xdr: "AAAA_TRUSTLINE_XDR",
    })),
    buildSetPausedTx: vi.fn(async () => ({
      xdr: "AAAA_SET_PAUSED_XDR",
      fee: "100",
    })),
    quoteVaultAction: vi.fn(async ({ action }: { action: string }) => ({
      action,
      fee: "0",
      ledger: 1,
      recommendedMinimum: action === "deposit" ? "9.9" : "4.9",
      slippageBps: 50,
    })),
    submitTx: vi.fn(async () => ({
      hash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      status: "SUCCESS",
      ledger: 1000,
    })),
    assertRequiredTrustlines: vi.fn().mockResolvedValue(undefined),
    fetchCoordinatorState: vi.fn(async () => ({
      protocol: "meridian",
      adapterId: "CADAPTER0000000000000000000000000000000000000000000000000001",
      totalShares: 1000,
      totalAssets: 1050,
      paused: false,
    })),
    fetchVaultAdmin: vi.fn(async () => FIXTURE_PUBLIC_KEY),
    getAdminActionHistoryPage: vi.fn(async () => ({
      actions: [],
      nextCursor: null,
    })),
    loadKeeperHeartbeatStore: vi.fn(() => ({})),
    getKeeperHeartbeat: vi.fn(async () => 1700000000000),
    isKeeperHealthy: vi.fn(() => true),
    KEEPER_SCHEDULE_MS: { accrual: 15 * 60_000, migration: 60 * 60_000 },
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

import {
  clearReadinessCache,
  createAdminChallenge,
  resetPositionReadCacheForTesting,
} from "@meridian/api-core";
import configHandler from "../v1/config.js";
import cspReportHandler from "../v1/csp-report.js";
import healthHandler from "../v1/health/[action].js";
import vaultsHandler from "../v1/vaults/index.js";
import vaultDetailHandler from "../v1/vaults/[vaultId].js";
import positionsHandler from "../v1/positions/[publicKey].js";
import positionHistoryHandler from "../v1/positions/[publicKey]/history.js";
import txHandler from "../v1/tx/[action].js";
import keepersHandler from "../v1/keepers/[action].js";
import adminHandler from "../v1/admin/[resource].js";

type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

interface BoundaryResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

interface BoundaryExpectation {
  status: number;
  errorCode?: string;
  allow?: string;
}

interface PublicRouteSpec {
  name: string;
  method: "GET" | "POST";
  url: string;
  unsupportedMethod: HttpMethod;
  validContentType?: string;
  /** Returns a fresh valid payload object for POST routes. */
  makeBody?: () => Promise<unknown> | unknown;
  vercel: {
    valid: BoundaryExpectation;
    unsupportedMethod: BoundaryExpectation;
    missingContentType: BoundaryExpectation;
    wrongContentTypeXml: BoundaryExpectation;
    wrongContentTypeText: BoundaryExpectation;
  };
  fastify: {
    valid: BoundaryExpectation;
    unsupportedMethod: BoundaryExpectation;
    missingContentType: BoundaryExpectation;
    wrongContentTypeXml: BoundaryExpectation;
    wrongContentTypeText: BoundaryExpectation;
  };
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
      const previous = query[k];
      query[k] = previous === undefined ? v : [...[previous].flat(), v];
    }
  }
  return { pathname: pathname ?? "", query };
}

/**
 * Dispatches a request to the matching Vercel serverless handler.
 *
 * When `rawBody` is supplied:
 * - If `Content-Type` is `application/json`, Vercel's runtime would pre-parse
 *   `req.body` as an object (matching how `admin/[resource].ts` reads `req.body`
 *   and how `readJsonBody` handles pre-parsed bodies).
 * - Otherwise, the raw bytes are exposed as a readable stream (and `req.body`
 *   is left as `rawBody` for `text/plain` or `undefined` when missing/XML),
 *   matching raw HTTP arrival without JSON pre-parsing.
 */
async function dispatchVercel(options: {
  method: HttpMethod;
  url: string;
  headers?: Record<string, string>;
  rawBody?: string;
}): Promise<BoundaryResponse> {
  const { pathname, query } = parseUrl(options.url);
  const resHeaders: Record<string, string> = {};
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
      resHeaders[name.toLowerCase()] = String(value);
      return this as VercelResponse;
    },
    getHeader(name: string) {
      return resHeaders[name.toLowerCase()];
    },
    end() {
      return this as VercelResponse;
    },
  };

  const reqHeaders: Record<string, string> = { ...(options.headers ?? {}) };
  const contentType = reqHeaders["content-type"]?.split(";")[0]?.trim();

  // `csp-report` disables Vercel's built-in bodyParser and always reads the stream.
  const isCspReport = pathname === "/api/v1/csp-report";
  const shouldPreParseJson =
    !isCspReport &&
    options.rawBody !== undefined &&
    contentType === "application/json";

  const stream =
    options.rawBody !== undefined && !shouldPreParseJson
      ? Readable.from([Buffer.from(options.rawBody, "utf8")])
      : undefined;

  const parsedBody = shouldPreParseJson
    ? JSON.parse(options.rawBody as string)
    : contentType === "text/plain"
      ? options.rawBody
      : undefined;

  const baseReq = Object.assign(stream ?? {}, {
    method: options.method,
    headers: reqHeaders,
    body: parsedBody,
    socket: { remoteAddress: "127.0.0.1" },
  });

  if (pathname === "/api/v1/config") {
    await configHandler(
      Object.assign(baseReq, { query }) as unknown as VercelRequest,
      res as VercelResponse
    );
  } else if (pathname === "/api/v1/csp-report") {
    await cspReportHandler(
      Object.assign(baseReq, { query }) as unknown as VercelRequest,
      res as VercelResponse
    );
  } else if (pathname.startsWith("/api/v1/health/")) {
    const action = pathname.replace("/api/v1/health/", "");
    await healthHandler(
      Object.assign(baseReq, {
        query: { ...query, action },
      }) as unknown as VercelRequest,
      res as VercelResponse
    );
  } else if (pathname === "/api/v1/vaults") {
    await vaultsHandler(
      Object.assign(baseReq, { query }) as unknown as VercelRequest,
      res as VercelResponse
    );
  } else if (pathname.startsWith("/api/v1/vaults/")) {
    const vaultId = pathname.replace("/api/v1/vaults/", "");
    await vaultDetailHandler(
      Object.assign(baseReq, {
        query: { ...query, vaultId },
      }) as unknown as VercelRequest,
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
      Object.assign(baseReq, {
        query: { ...query, publicKey },
      }) as unknown as VercelRequest,
      res as VercelResponse
    );
  } else if (pathname.startsWith("/api/v1/positions/")) {
    const publicKey = pathname.replace("/api/v1/positions/", "");
    await positionsHandler(
      Object.assign(baseReq, {
        query: { ...query, publicKey },
      }) as unknown as VercelRequest,
      res as VercelResponse
    );
  } else if (pathname.startsWith("/api/v1/tx/")) {
    const action = pathname.replace("/api/v1/tx/", "");
    await txHandler(
      Object.assign(baseReq, {
        query: { ...query, action },
      }) as unknown as VercelRequest,
      res as VercelResponse
    );
  } else if (pathname.startsWith("/api/v1/keepers/")) {
    const action = pathname.replace("/api/v1/keepers/", "");
    await keepersHandler(
      Object.assign(baseReq, {
        query: { ...query, action },
      }) as unknown as VercelRequest,
      res as VercelResponse
    );
  } else if (pathname.startsWith("/api/v1/admin/")) {
    const resource = pathname.replace("/api/v1/admin/", "");
    await adminHandler(
      Object.assign(baseReq, {
        query: { ...query, resource },
      }) as unknown as VercelRequest,
      res as VercelResponse
    );
  } else {
    throw new Error(`Unhandled route in boundary test dispatcher: ${pathname}`);
  }

  return { status: statusCode, headers: resHeaders, body: responseBody };
}

function assertBoundaryResponse(
  res: BoundaryResponse,
  expected: BoundaryExpectation,
  context: string
): void {
  expect(res.status, `${context}: status`).toBe(expected.status);
  expect(
    res.headers["x-request-id"],
    `${context}: X-Request-ID header`
  ).toEqual(expect.any(String));

  if (expected.allow !== undefined) {
    expect(res.headers["allow"], `${context}: Allow header`).toBe(
      expected.allow
    );
  }

  if (expected.status >= 400) {
    expect(res.body, `${context}: shared error envelope`).toMatchObject({
      error: {
        code: expected.errorCode ?? expect.any(String),
        message: expect.any(String),
        requestId: res.headers["x-request-id"],
      },
    });
  }
}

async function makeSignedVerifyBody(): Promise<{
  address: string;
  challenge: string;
  signature: string;
}> {
  const issued = await createAdminChallenge(FIXTURE_PUBLIC_KEY);
  const { challenge } = issued.body as { challenge: string };
  const digest = createHash("sha256")
    .update(Buffer.from(`Stellar Signed Message:\n${challenge}`, "utf8"))
    .digest();
  const signature = FIXTURE_KEYPAIR.sign(digest).toString("base64");
  return { address: FIXTURE_PUBLIC_KEY, challenge, signature };
}

const GET_OK_BOTH = {
  valid: { status: 200 },
  unsupportedMethod: {
    status: 405,
    errorCode: "METHOD_NOT_ALLOWED",
    allow: "GET",
  },
  missingContentType: { status: 200 },
  wrongContentTypeXml: { status: 200 },
  wrongContentTypeText: { status: 200 },
} as const;

/**
 * For `POST /api/v1/tx/*`:
 * - Vercel's `readJsonBody` parses JSON bytes from the stream regardless of
 *   `Content-Type`, so a valid JSON body succeeds even when `Content-Type` is
 *   missing or wrong.
 * - Fastify enforces `Content-Type`: missing `Content-Type` and
 *   `application/xml` fail with `415 FST_ERR_CTP_INVALID_MEDIA_TYPE`, while
 *   `text/plain` is parsed as a string and rejected by schema validation with
 *   `400 VALIDATION_ERROR`.
 */
const TX_POST_VERCEL = {
  valid: { status: 200 },
  unsupportedMethod: {
    status: 405,
    errorCode: "METHOD_NOT_ALLOWED",
    allow: "POST",
  },
  missingContentType: { status: 200 },
  wrongContentTypeXml: { status: 200 },
  wrongContentTypeText: { status: 200 },
} as const;

const TX_POST_FASTIFY = {
  valid: { status: 200 },
  unsupportedMethod: {
    status: 405,
    errorCode: "METHOD_NOT_ALLOWED",
    allow: "POST",
  },
  missingContentType: {
    status: 415,
    errorCode: "FST_ERR_CTP_INVALID_MEDIA_TYPE",
  },
  wrongContentTypeXml: {
    status: 415,
    errorCode: "FST_ERR_CTP_INVALID_MEDIA_TYPE",
  },
  wrongContentTypeText: {
    status: 400,
    errorCode: "VALIDATION_ERROR",
  },
} as const;

/**
 * For `POST /api/v1/admin/{challenge,verify}`:
 * - Vercel reads pre-parsed `req.body` directly without calling `readJsonBody`,
 *   so missing or non-JSON `Content-Type` yields `400 VALIDATION_ERROR`.
 * - Fastify rejects missing `Content-Type` and `application/xml` with
 *   `415 FST_ERR_CTP_INVALID_MEDIA_TYPE`, and `text/plain` with
 *   `400 VALIDATION_ERROR`.
 */
const ADMIN_POST_VERCEL = {
  valid: { status: 200 },
  unsupportedMethod: {
    status: 405,
    errorCode: "METHOD_NOT_ALLOWED",
    allow: "POST",
  },
  missingContentType: { status: 400, errorCode: "VALIDATION_ERROR" },
  wrongContentTypeXml: { status: 400, errorCode: "VALIDATION_ERROR" },
  wrongContentTypeText: { status: 400, errorCode: "VALIDATION_ERROR" },
} as const;

const PUBLIC_ROUTES: PublicRouteSpec[] = [
  {
    name: "GET /api/v1/config",
    method: "GET",
    url: "/api/v1/config",
    unsupportedMethod: "POST",
    vercel: GET_OK_BOTH,
    fastify: GET_OK_BOTH,
  },
  {
    name: "GET /api/v1/vaults",
    method: "GET",
    url: "/api/v1/vaults",
    unsupportedMethod: "POST",
    vercel: GET_OK_BOTH,
    fastify: GET_OK_BOTH,
  },
  {
    name: "GET /api/v1/vaults?view=state",
    method: "GET",
    url: "/api/v1/vaults?view=state",
    unsupportedMethod: "PUT",
    vercel: GET_OK_BOTH,
    fastify: GET_OK_BOTH,
  },
  {
    name: "GET /api/v1/vaults?view=history",
    method: "GET",
    url: "/api/v1/vaults?view=history&vaultId=meridian-usdc",
    unsupportedMethod: "DELETE",
    vercel: GET_OK_BOTH,
    fastify: GET_OK_BOTH,
  },
  {
    name: "GET /api/v1/vaults/:vaultId",
    method: "GET",
    url: "/api/v1/vaults/meridian-usdc",
    unsupportedMethod: "POST",
    vercel: GET_OK_BOTH,
    fastify: GET_OK_BOTH,
  },
  {
    name: "GET /api/v1/positions/:publicKey",
    method: "GET",
    url: `/api/v1/positions/${FIXTURE_PUBLIC_KEY}`,
    unsupportedMethod: "POST",
    vercel: GET_OK_BOTH,
    fastify: GET_OK_BOTH,
  },
  {
    name: "GET /api/v1/positions/:publicKey/history",
    method: "GET",
    url: `/api/v1/positions/${FIXTURE_PUBLIC_KEY}/history?days=30`,
    unsupportedMethod: "POST",
    vercel: GET_OK_BOTH,
    fastify: GET_OK_BOTH,
  },
  {
    name: "GET /api/v1/health/live",
    method: "GET",
    url: "/api/v1/health/live",
    unsupportedMethod: "POST",
    vercel: GET_OK_BOTH,
    fastify: GET_OK_BOTH,
  },
  {
    name: "GET /api/v1/health/ready",
    method: "GET",
    url: "/api/v1/health/ready",
    unsupportedMethod: "POST",
    vercel: GET_OK_BOTH,
    fastify: GET_OK_BOTH,
  },
  {
    // Difference: Vercel's `action === "health"` branch does not check the
    // method, so other verbs run the same handler and return 200; Fastify only
    // registers GET on `/api/v1/keepers/health` and returns 404 for other verbs.
    name: "GET /api/v1/keepers/health",
    method: "GET",
    url: "/api/v1/keepers/health",
    unsupportedMethod: "POST",
    vercel: {
      ...GET_OK_BOTH,
      unsupportedMethod: { status: 200 },
    },
    fastify: {
      ...GET_OK_BOTH,
      unsupportedMethod: { status: 404, errorCode: "NOT_FOUND" },
    },
  },
  {
    name: "POST /api/v1/tx/deposit",
    method: "POST",
    url: "/api/v1/tx/deposit",
    unsupportedMethod: "GET",
    validContentType: "application/json",
    makeBody: () => ({
      walletAddress: FIXTURE_PUBLIC_KEY,
      vaultId: "meridian-usdc",
      amount: "100.5",
      riskAcknowledged: true,
    }),
    vercel: TX_POST_VERCEL,
    fastify: TX_POST_FASTIFY,
  },
  {
    name: "POST /api/v1/tx/withdraw",
    method: "POST",
    url: "/api/v1/tx/withdraw",
    unsupportedMethod: "GET",
    validContentType: "application/json",
    makeBody: () => ({
      walletAddress: FIXTURE_PUBLIC_KEY,
      vaultId: "meridian-usdc",
      shares: "50",
    }),
    vercel: TX_POST_VERCEL,
    fastify: TX_POST_FASTIFY,
  },
  {
    name: "POST /api/v1/tx/withdraw-assets",
    method: "POST",
    url: "/api/v1/tx/withdraw-assets",
    unsupportedMethod: "GET",
    validContentType: "application/json",
    makeBody: () => ({
      walletAddress: FIXTURE_PUBLIC_KEY,
      vaultId: "meridian-usdc",
      assets: "5",
      max_shares_in: "5.1",
    }),
    vercel: TX_POST_VERCEL,
    fastify: TX_POST_FASTIFY,
  },
  {
    name: "POST /api/v1/tx/add-trustline",
    method: "POST",
    url: "/api/v1/tx/add-trustline",
    unsupportedMethod: "PUT",
    validContentType: "application/json",
    makeBody: () => ({ walletAddress: FIXTURE_PUBLIC_KEY }),
    vercel: TX_POST_VERCEL,
    fastify: TX_POST_FASTIFY,
  },
  {
    name: "POST /api/v1/tx/set-paused",
    method: "POST",
    url: "/api/v1/tx/set-paused",
    unsupportedMethod: "DELETE",
    validContentType: "application/json",
    makeBody: () => ({
      walletAddress: FIXTURE_PUBLIC_KEY,
      vaultId: "meridian-usdc",
      paused: true,
    }),
    vercel: TX_POST_VERCEL,
    fastify: TX_POST_FASTIFY,
  },
  {
    name: "POST /api/v1/tx/quote",
    method: "POST",
    url: "/api/v1/tx/quote",
    unsupportedMethod: "GET",
    validContentType: "application/json",
    makeBody: () => ({
      action: "deposit",
      walletAddress: FIXTURE_PUBLIC_KEY,
      vaultId: "meridian-usdc",
      amount: "10",
    }),
    vercel: TX_POST_VERCEL,
    fastify: TX_POST_FASTIFY,
  },
  {
    name: "POST /api/v1/tx/submit",
    method: "POST",
    url: "/api/v1/tx/submit",
    unsupportedMethod: "GET",
    validContentType: "application/json",
    makeBody: () => ({ xdr: "AAAA_SIGNED_TRANSACTION_ENVELOPE_XDR" }),
    vercel: TX_POST_VERCEL,
    fastify: TX_POST_FASTIFY,
  },
  {
    name: "POST /api/v1/admin/challenge",
    method: "POST",
    url: "/api/v1/admin/challenge",
    unsupportedMethod: "GET",
    validContentType: "application/json",
    makeBody: () => ({ address: FIXTURE_PUBLIC_KEY }),
    vercel: ADMIN_POST_VERCEL,
    fastify: TX_POST_FASTIFY,
  },
  {
    name: "POST /api/v1/admin/verify",
    method: "POST",
    url: "/api/v1/admin/verify",
    unsupportedMethod: "GET",
    validContentType: "application/json",
    makeBody: makeSignedVerifyBody,
    vercel: ADMIN_POST_VERCEL,
    fastify: TX_POST_FASTIFY,
  },
  {
    // Difference: `/api/v1/csp-report` is only mounted as a Vercel serverless
    // function; the local Fastify server does not register it and answers 404.
    name: "POST /api/v1/csp-report",
    method: "POST",
    url: "/api/v1/csp-report",
    unsupportedMethod: "GET",
    validContentType: "application/csp-report",
    makeBody: () => ({
      "csp-report": {
        "effective-directive": "script-src",
        disposition: "report",
      },
    }),
    vercel: {
      valid: { status: 204 },
      unsupportedMethod: {
        status: 405,
        errorCode: "METHOD_NOT_ALLOWED",
        allow: "POST",
      },
      missingContentType: { status: 415, errorCode: "HTTP_ERROR" },
      wrongContentTypeXml: { status: 415, errorCode: "HTTP_ERROR" },
      wrongContentTypeText: { status: 415, errorCode: "HTTP_ERROR" },
    },
    fastify: {
      valid: { status: 404, errorCode: "NOT_FOUND" },
      unsupportedMethod: { status: 404, errorCode: "NOT_FOUND" },
      missingContentType: { status: 404, errorCode: "NOT_FOUND" },
      wrongContentTypeXml: { status: 404, errorCode: "NOT_FOUND" },
      wrongContentTypeText: { status: 404, errorCode: "NOT_FOUND" },
    },
  },
];

describe("Public API route boundary matrix (Vercel & Fastify)", () => {
  let fastifyApp: FastifyInstance;

  beforeAll(async () => {
    fastifyApp = await buildApp({ logger: false, enableRateLimit: false });
    await fastifyApp.ready();
  }, 30_000);

  afterAll(async () => {
    await fastifyApp.close();
  });

  beforeEach(() => {
    resetRateLimitForTesting();
    resetPositionReadCacheForTesting();
    clearReadinessCache();
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    vi.stubEnv("UPSTASH_REDIS_REST_KV_REST_API_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_KV_REST_API_TOKEN", "");
    vi.stubEnv("MERIDIAN_ADMIN_SESSION_SECRET", FIXTURE_SESSION_SECRET);
    vi.spyOn(console, "info").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function dispatchFastify(options: {
    method: HttpMethod;
    url: string;
    headers?: Record<string, string>;
    rawBody?: string;
  }): Promise<BoundaryResponse> {
    // Pass raw bytes as a Buffer so light-my-request does not inject a default
    // Content-Type header when testing a missing Content-Type.
    const res = await fastifyApp.inject({
      method: options.method,
      url: options.url,
      ...(options.headers ? { headers: options.headers } : {}),
      ...(options.rawBody !== undefined
        ? { payload: Buffer.from(options.rawBody, "utf8") }
        : {}),
    });

    let body: unknown;
    try {
      body = res.json();
    } catch {
      body = res.body;
    }

    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(res.headers)) {
      if (typeof v === "string") headers[k.toLowerCase()] = v;
    }

    return { status: res.statusCode, headers, body };
  }

  describe.each(PUBLIC_ROUTES)("$name", (route) => {
    it("accepts a valid request", async () => {
      const validHeaders = route.validContentType
        ? { "content-type": route.validContentType }
        : undefined;

      const vercelBody = route.makeBody
        ? JSON.stringify(await route.makeBody())
        : undefined;
      const vercelRes = await dispatchVercel({
        method: route.method,
        url: route.url,
        ...(validHeaders ? { headers: validHeaders } : {}),
        ...(vercelBody !== undefined ? { rawBody: vercelBody } : {}),
      });
      assertBoundaryResponse(
        vercelRes,
        route.vercel.valid,
        `Vercel valid ${route.name}`
      );

      const fastifyBody = route.makeBody
        ? JSON.stringify(await route.makeBody())
        : undefined;
      const fastifyRes = await dispatchFastify({
        method: route.method,
        url: route.url,
        ...(validHeaders ? { headers: validHeaders } : {}),
        ...(fastifyBody !== undefined ? { rawBody: fastifyBody } : {}),
      });
      assertBoundaryResponse(
        fastifyRes,
        route.fastify.valid,
        `Fastify valid ${route.name}`
      );
    });

    it(`rejects unsupported HTTP method ${route.unsupportedMethod}`, async () => {
      const vercelRes = await dispatchVercel({
        method: route.unsupportedMethod,
        url: route.url,
      });
      assertBoundaryResponse(
        vercelRes,
        route.vercel.unsupportedMethod,
        `Vercel ${route.unsupportedMethod} ${route.name}`
      );

      const fastifyRes = await dispatchFastify({
        method: route.unsupportedMethod,
        url: route.url,
      });
      assertBoundaryResponse(
        fastifyRes,
        route.fastify.unsupportedMethod,
        `Fastify ${route.unsupportedMethod} ${route.name}`
      );
    });

    it("handles a missing Content-Type header predictably", async () => {
      const vercelBody = route.makeBody
        ? JSON.stringify(await route.makeBody())
        : undefined;
      const vercelRes = await dispatchVercel({
        method: route.method,
        url: route.url,
        ...(vercelBody !== undefined ? { rawBody: vercelBody } : {}),
      });
      assertBoundaryResponse(
        vercelRes,
        route.vercel.missingContentType,
        `Vercel missing Content-Type ${route.name}`
      );

      const fastifyBody = route.makeBody
        ? JSON.stringify(await route.makeBody())
        : undefined;
      const fastifyRes = await dispatchFastify({
        method: route.method,
        url: route.url,
        ...(fastifyBody !== undefined ? { rawBody: fastifyBody } : {}),
      });
      assertBoundaryResponse(
        fastifyRes,
        route.fastify.missingContentType,
        `Fastify missing Content-Type ${route.name}`
      );
    });

    it.each([
      ["application/xml", "wrongContentTypeXml"],
      ["text/plain", "wrongContentTypeText"],
    ] as const)(
      "handles wrong Content-Type %s predictably",
      async (contentType, key) => {
        const vercelBody = route.makeBody
          ? JSON.stringify(await route.makeBody())
          : undefined;
        const vercelRes = await dispatchVercel({
          method: route.method,
          url: route.url,
          headers: { "content-type": contentType },
          ...(vercelBody !== undefined ? { rawBody: vercelBody } : {}),
        });
        assertBoundaryResponse(
          vercelRes,
          route.vercel[key],
          `Vercel ${contentType} ${route.name}`
        );

        const fastifyBody = route.makeBody
          ? JSON.stringify(await route.makeBody())
          : undefined;
        const fastifyRes = await dispatchFastify({
          method: route.method,
          url: route.url,
          headers: { "content-type": contentType },
          ...(fastifyBody !== undefined ? { rawBody: fastifyBody } : {}),
        });
        assertBoundaryResponse(
          fastifyRes,
          route.fastify[key],
          `Fastify ${contentType} ${route.name}`
        );
      }
    );
  });
});
