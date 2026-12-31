import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  VaultListResponseSchema,
  VaultDetailResponseSchema,
  PositionsResponseSchema,
  PositionHistoryResponseSchema,
  VaultStateResponseSchema,
  AdminHistoryResponseSchema,
  SimulatedTransactionResponseSchema,
  TrustlineTransactionResponseSchema,
  SubmitResponseSchema,
} from "@meridian/shared";
import { z } from "zod";

vi.mock("../_lib/middleware.js", async () => {
  const actual = await vi.importActual<typeof import("../_lib/middleware.js")>(
    "../_lib/middleware.js"
  );
  return {
    ...actual,
    checkRateLimit: vi.fn(
      async (...args: Parameters<typeof actual.checkRateLimit>) =>
        actual.checkRateLimit(...args)
    ),
  };
});

// The route tests cover HTTP dispatch and response handling. Authentication
// itself is covered by packages/api-core/src/admin-auth.test.ts; keep these
// tests independent of session-secret and on-chain-admin state.
const verifyAdminMock = vi.hoisted(() =>
  vi.fn(async (): Promise<{ status: number; body: unknown } | null> => null)
);
vi.mock(
  "../../packages/api-core/dist/admin-auth.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    verifyAdmin: verifyAdminMock,
  })
);

// Stub the workspace builders/readers — these tests exercise the HTTP handler
// contract (method guards, field validation, status codes, payload shape), not
// the Soroban transaction building, which is unit-tested in the helpers package.
vi.mock("@meridian/stellar-sdk-helpers", async (importOriginal) => {
  // Keep the real error classes: api-core narrows on `instanceof`, so a
  // stubbed class would stop behaving like the error it maps to an HTTP status.
  const actual =
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>();
  return {
    ContractSimulationError: actual.ContractSimulationError,
    TransactionExpiredError: actual.TransactionExpiredError,
    StaleSequenceError: actual.StaleSequenceError,
    InsufficientFeeError: actual.InsufficientFeeError,
    InsufficientXlmError: actual.InsufficientXlmError,
    OnChainFailureError: actual.OnChainFailureError,
    InvalidTransactionError: actual.InvalidTransactionError,
    TransactionOutcomeUnknownError: actual.TransactionOutcomeUnknownError,
    InvalidAdminHistoryCursorError: actual.InvalidAdminHistoryCursorError,
    getAdminActionHistoryPage: vi.fn(async () => ({
      vaultId: "meridian-usdc",
      contractId:
        "CVAULT123456789012345678901234567890123456789012345678901234",
      actions: [],
      nextCursor: null,
      updatedAt: new Date().toISOString(),
    })),
    // The keeper health report reads the event index cursor through this loader.
    loadEventIndexStore: vi.fn(() => ({
      getCursor: vi.fn(async () => null),
    })),
    evaluateEventIndexHealth: actual.evaluateEventIndexHealth,
    EVENT_INDEX_MAX_HEALTHY_LAG_LEDGERS:
      actual.EVENT_INDEX_MAX_HEALTHY_LAG_LEDGERS,
    MissingTrustlineError: actual.MissingTrustlineError,
    redactedErrorMessage: vi.fn((err: unknown) => {
      if (!(err instanceof Error)) return "Keeper operation failed";
      const first = err.message.split("\n")[0]?.trim();
      if (!first || /https?:\/\/|C[A-Z2-7]{50,}/.test(first))
        return "Keeper operation failed";
      return first;
    }),
    buildDepositTx: vi.fn(async () => ({
      xdr: "DEPOSIT_XDR",
      fee: "100",
      simulationResult: "95000000",
    })),
    buildWithdrawTx: vi.fn(async () => ({
      xdr: "WITHDRAW_XDR",
      fee: "100",
      simulationResult: "49500000",
    })),
    buildWithdrawAssetsTx: vi.fn(async () => ({
      xdr: "WITHDRAW_ASSETS_XDR",
      fee: "100",
      simulationResult: "49500000",
    })),
    buildAddTrustlineTx: vi.fn(async () => ({ xdr: "TRUST_XDR" })),
    // Prices the slippage floor when a build request omits its minimum.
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
    })),
    loadBlendAccrualKeeperConfig: vi.fn(() => ({
      network: {
        network: "testnet",
        rpcUrl: "https://rpc.example",
        passphrase: "Test SDF Network ; September 2015",
      },
      secretKey: "SECRET",
      maxAttempts: 3,
      baseDelayMs: 1,
      rpcTimeoutMs: 100,
    })),
    runBlendAccrualKeeper: vi.fn(async () => ({
      network: "testnet",
      startedAt: "2026-08-06T00:00:00.000Z",
      finishedAt: "2026-08-06T00:00:01.000Z",
      discoveredAdapters: 1,
      blendAdapters: 1,
      successes: [
        {
          vaultId: "meridian-usdc",
          adapterId: "CADAPTER",
          hash: "HASH",
          ledger: 123,
          attempts: 1,
        },
      ],
      skipped: [],
      failures: [],
    })),
    isMigrationKeeperConfigured: vi.fn(
      (env: Record<string, string | undefined>) =>
        Boolean(env.MERIDIAN_MIGRATION_KEEPER_SECRET_KEY?.trim())
    ),
    isAlertKeeperConfigured: vi.fn((env: Record<string, string | undefined>) =>
      Boolean(env.MERIDIAN_ALERT_WEBHOOK_URL?.trim())
    ),
    isTtlKeeperConfigured: vi.fn((env: Record<string, string | undefined>) =>
      Boolean(
        env.MERIDIAN_KEEPER_SECRET_KEY?.trim() || env.KEEPER_SECRET_KEY?.trim()
      )
    ),
    loadTtlKeeperConfig: vi.fn(() => ({
      network: {
        network: "testnet",
        rpcUrl: "https://rpc.example",
        passphrase: "Test SDF Network ; September 2015",
      },
      secretKey: "SKEY",
      maxAttempts: 3,
      baseDelayMs: 1,
      rpcTimeoutMs: 100,
      submissionTtlMs: 360_000,
      maxHoldersPerRun: 25,
      nearExpiryThresholdLedgers: 113 * 17_280,
    })),
    loadKeeperStateStore: vi.fn(() => ({})),
    runTtlKeeper: vi.fn(async () => ({
      network: "testnet",
      startedAt: "2026-08-06T00:00:00.000Z",
      finishedAt: "2026-08-06T00:00:01.000Z",
      vaultsChecked: 1,
      holdersConsidered: 1,
      extended: [],
      skipped: [],
      failures: [],
    })),
    loadMigrationKeeperConfig: vi.fn(() => ({
      network: {
        network: "testnet",
        rpcUrl: "https://rpc.example",
        passphrase: "Test SDF Network ; September 2015",
      },
      secretKey: "SECRET",
      maxAttempts: 3,
      baseDelayMs: 1,
      rpcTimeoutMs: 100,
      minImprovementBps: 50,
      maxSlippageBps: 100,
      candidateAdapters: {},
    })),
    runMigrationKeeper: vi.fn(async () => ({
      network: "testnet",
      startedAt: "2026-08-06T00:00:00.000Z",
      finishedAt: "2026-08-06T00:00:01.000Z",
      discoveredVaults: 1,
      migrations: [],
      skipped: [
        { vaultId: "meridian-usdc", reason: "current rate unavailable" },
      ],
      failures: [],
    })),
    fetchVaultsWithCache: vi.fn(async () => ({
      vaults: [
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
      ],
      cached: false,
    })),
    fetchAllVaults: vi.fn(async () => [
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
    ]),
    selectBestVault: vi.fn(() => ({ id: "blend-usdc-fixed" })),
    isVaultCacheWarm: vi.fn(() => false),
    resolvePositions: vi.fn(async () => [
      {
        vaultId: "blend-usdc-fixed",
        shares: 1,
        deposited: 1,
        earned: 0,
        entryTime: 0,
      },
    ]),
    getLatestLedgerSequence: vi.fn(async () => 100),
    consoleLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    loadKeeperHeartbeatStore: vi.fn(() => ({
      get: vi.fn(async () => null),
      set: vi.fn(async () => {}),
    })),
    loadAlertStateStore: vi.fn(() => ({
      getCursor: vi.fn(async () => null),
      advanceCursor: vi.fn(async () => true),
      isDelivered: vi.fn(async () => false),
      markDelivered: vi.fn(async () => {}),
    })),
    recordKeeperHeartbeat: vi.fn(async () => {}),
    getKeeperHeartbeat: vi.fn(async () => null),
    isKeeperHealthy: vi.fn(() => false),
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
        "blend-usdc-fixed": {
          id: "blend-usdc-fixed",
          name: "Blend",
          protocol: "blend",
          label: "USDC Fixed",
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
        "blend-usdc-fixed": {
          id: "blend-usdc-fixed",
          name: "Blend",
          protocol: "blend",
          label: "USDC Fixed",
          contractId:
            "CBRAD5MD7CCXNXRLRGTRKG4NNZKR3N643VUEBNJGWB2L6KLZDLFWMXHQ",
          assetId: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
          asset: "USDC",
        },
      },
    },
    fetchGovernanceState: vi.fn(async () => ({
      migration: null,
      pendingAdmin: null,
      totalDepositCap: "0",
      depositCap: "0",
    })),
    listConfiguredAdapterIds: vi.fn(() => []),
    buildCancelMigrationTx: vi.fn(async () => ({
      xdr: "CANCEL_XDR",
      fee: "100",
    })),
    fetchTreasurySummary: vi.fn(async () => ({
      treasury: "GTREASURY",
      treasuryShareBalance: "5",
      events: [],
      totals: { feeStroops: "0", treasurySharesStroops: "0" },
    })),
    fetchCoordinatorState: vi.fn(async () => ({
      protocol: "blend",
      adapterId: "CADAPTER",
      totalShares: 1000,
      totalAssets: 1050,
      paused: false,
    })),
    loadAlertKeeperConfig: vi.fn(() => ({
      network: {
        network: "testnet",
        rpcUrl: "https://rpc.example",
        passphrase: "Test SDF Network ; September 2015",
      },
      webhookUrl: "https://hooks.example.com/webhook",
      webhookSecret: "test-secret",
      maxAttempts: 3,
      baseDelayMs: 1,
      rpcTimeoutMs: 100,
    })),
    runAlertKeeper: vi.fn(async () => ({
      network: "testnet",
      startedAt: "2026-08-06T00:00:00.000Z",
      finishedAt: "2026-08-06T00:00:01.000Z",
      vaultsChecked: 1,
      alertsSent: [],
      failures: [],
    })),
    // api-core now calls this on the deposit/withdraw build path. Without a
    // stub it resolved to `undefined` and threw, turning the tx cases into 500s
    // instead of their expected statuses.
    assertRequiredTrustlines: vi.fn().mockResolvedValue(undefined),
    loadPositionSnapshotStore: vi.fn(() => ({})),
    recordPositionSnapshot: vi.fn(async () => true),
    getPositionHistory: vi.fn(async () => []),
    HISTORY_DEFAULT_DAYS: 30,
    HISTORY_MAX_DAYS: 90,
    runPositionSnapshotKeeper: vi.fn(async () => ({
      network: "testnet",
      tracked: 2,
      processed: 2,
      recorded: 2,
      skipped: 0,
      failures: [],
    })),
    isKeeperDoctorTarget: vi.fn((value: unknown) =>
      ["migration", "accrual", "alert", "snapshot", "ttl"].includes(
        String(value)
      )
    ),
    runKeeperDoctor: vi.fn(async () => ({
      keeper: "migration",
      network: "testnet",
      checkedAt: "2026-11-20T00:00:00.000Z",
      status: "pass",
      ok: true,
      signerPublicKey:
        "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
      checks: [
        {
          id: "signer_derivation",
          status: "pass",
          summary: "Derived signer public key from configured secret key",
        },
      ],
      blockedReasons: [],
    })),
  };
});

import txHandler from "../v1/tx/[action]";
import vaultsHandler from "../v1/vaults/index";
import vaultDetailHandler from "../v1/vaults/[vaultId]";
import positionsHandler from "../v1/positions/[publicKey]";
import keepersHandler from "../v1/keepers/[action]";
import positionHistoryHandler from "../v1/positions/[publicKey]/history";
import adminHandler from "../v1/admin/[resource]";
import {
  checkRateLimit,
  resetRateLimitForTesting,
} from "../_lib/middleware.js";
import {
  buildDepositTx,
  buildWithdrawTx,
  buildWithdrawAssetsTx,
  submitTx,
  runBlendAccrualKeeper,
  runMigrationKeeper,
  resolvePositions,
  recordKeeperHeartbeat,
  getKeeperHeartbeat,
  isKeeperHealthy,
  fetchCoordinatorState,
  fetchGovernanceState,
  fetchTreasurySummary,
  runAlertKeeper,
  assertRequiredTrustlines,
  MissingTrustlineError,
  TransactionExpiredError,
  OnChainFailureError,
  getPositionHistory,
  runPositionSnapshotKeeper,
  runKeeperDoctor,
  fetchAllVaults,
  fetchVaultsWithCache,
} from "@meridian/stellar-sdk-helpers";
import { resetPositionReadCacheForTesting } from "@meridian/api-core";
import { MAX_BODY_BYTES } from "@meridian/shared";

// A 56-char Stellar public key shape (only the length is validated).
const PUBKEY = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const fakeReq = (obj: object) =>
  ({ headers: {}, ...obj }) as unknown as VercelRequest;

interface FakeRes {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
  status(code: number): FakeRes;
  json(payload: unknown): FakeRes;
  send(payload: string): FakeRes;
  end(): FakeRes;
  setHeader(key: string, value: string): void;
}

function makeRes(): FakeRes & VercelResponse {
  const r: FakeRes = {
    statusCode: 200,
    body: undefined,
    headers: {},
    status(code: number) {
      r.statusCode = code;
      return r;
    },
    json(payload: unknown) {
      r.body = payload;
      return r;
    },
    send(payload: string) {
      r.body = JSON.parse(payload);
      return r;
    },
    end() {
      return r;
    },
    setHeader(key: string, value: string) {
      r.headers[key] = value;
    },
  };
  return r as unknown as FakeRes & VercelResponse;
}

function expectErrorResponse(
  res: FakeRes,
  message: string | ReturnType<typeof expect.stringContaining>,
  code?: string
) {
  expect(res.body).toMatchObject({
    error: {
      ...(code ? { code } : {}),
      message,
      requestId: expect.any(String),
    },
  });
  expect(res.headers["X-Request-ID"]).toBe(
    (res.body as { error: { requestId: string } }).error.requestId
  );
}

/**
 * Assert that a successful response body parses against its Zod schema.
 * This validates that the actual response matches the shared schema definitions.
 */
function assertSchemaResponse(
  handlerName: string,
  body: unknown,
  schema: z.ZodSchema
): void {
  const result = schema.safeParse(body);
  if (!result.success) {
    const zodError: z.ZodError = result.error;
    throw new Error(
      `[Schema Validation Failure] ${handlerName} returned a body that does not match its Zod schema:\n` +
        `  Errors: ${zodError.issues.map((e) => `${e.path.join(".")}: ${e.message}`).join("; ")}\n` +
        `  Body: ${JSON.stringify(body)}`
    );
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimitForTesting();
  resetPositionReadCacheForTesting();
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
  vi.stubEnv("UPSTASH_REDIS_REST_KV_REST_API_URL", "");
  vi.stubEnv("UPSTASH_REDIS_REST_KV_REST_API_TOKEN", "");
  process.env.CRON_SECRET = "cron-secret";
  process.env.MERIDIAN_MIGRATION_KEEPER_SECRET_KEY = "S".repeat(56);
  process.env.MERIDIAN_ALERT_WEBHOOK_URL = "https://hooks.example.com/webhook";
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/v1/positions/[publicKey]", () => {
  it("sets an explicit Cache-Control header", async () => {
    const res = makeRes();
    await positionsHandler(
      fakeReq({
        query: { publicKey: PUBKEY },
        method: "GET",
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.headers["Cache-Control"]).toBe("no-store");
  });
});

describe("POST /api/v1/tx/deposit", () => {
  it("returns 503 when the upstream rate limiter fails", async () => {
    vi.mocked(checkRateLimit).mockRejectedValueOnce(
      new Error("Upstash timeout")
    );

    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "deposit" },
        method: "POST",
        body: {
          walletAddress: PUBKEY,
          vaultId: "blend-usdc-fixed",
          amount: "10",
        },
      }),
      res
    );

    expect(res.statusCode).toBe(503);
    expectErrorResponse(res, "Rate limiter unavailable; refusing to run");
  });

  it("rejects non-POST methods with 405", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "deposit" },
        method: "GET",
        body: {},
      }),
      res
    );
    expect(res.statusCode).toBe(405);
  });

  it("rejects an oversized Content-Length with 413 before building", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "deposit" },
        method: "POST",
        headers: { "content-length": String(MAX_BODY_BYTES + 1) },
        body: {},
      }),
      res
    );
    expect(res.statusCode).toBe(413);
    expect(res.body).toMatchObject({
      error: {
        code: "PAYLOAD_TOO_LARGE",
        message: "Payload too large",
      },
    });
    expect(buildDepositTx).not.toHaveBeenCalled();
  });

  it("returns 400 listing the missing fields", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "deposit" },
        method: "POST",
        body: { walletAddress: PUBKEY },
      }),
      res
    );
    expect(res.statusCode).toBe(400);
    expectErrorResponse(
      res,
      "vaultId: Invalid input: expected string, received undefined; amount: Invalid input: expected string, received undefined; riskAcknowledged: Invalid input: expected true"
    );
  });

  it("rejects a deposit request missing risk acknowledgement", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "deposit" },
        method: "POST",
        body: {
          walletAddress: PUBKEY,
          vaultId: "blend-usdc-fixed",
          amount: "10",
        },
      }),
      res
    );
    expect(res.statusCode).toBe(400);
    expect(buildDepositTx).not.toHaveBeenCalled();
  });

  it("builds the deposit transaction and returns the XDR", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "deposit" },
        method: "POST",
        body: {
          walletAddress: PUBKEY,
          vaultId: "blend-usdc-fixed",
          amount: "10",
          riskAcknowledged: true,
        },
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      xdr: "DEPOSIT_XDR",
      fee: "100",
      simulationResult: "95000000",
    });
    assertSchemaResponse(
      "POST /api/v1/tx/deposit",
      res.body,
      SimulatedTransactionResponseSchema
    );
    expect(buildDepositTx).toHaveBeenCalledOnce();
  });

  it("accepts and forwards min_shares_out in deposit request", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "deposit" },
        method: "POST",
        body: {
          walletAddress: PUBKEY,
          vaultId: "blend-usdc-fixed",
          amount: "10",
          min_shares_out: "9.5",
          riskAcknowledged: true,
        },
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(buildDepositTx).toHaveBeenCalledWith(
      "blend-usdc-fixed",
      PUBKEY,
      "10",
      expect.anything(),
      "9.5"
    );
  });

  it("surfaces builder errors as 500", async () => {
    vi.mocked(buildDepositTx).mockRejectedValueOnce(
      new Error("USDC trustline missing")
    );
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "deposit" },
        method: "POST",
        body: {
          walletAddress: PUBKEY,
          vaultId: "blend-usdc-fixed",
          amount: "10",
          riskAcknowledged: true,
        },
      }),
      res
    );
    expect(res.statusCode).toBe(500);
    expectErrorResponse(res, "USDC trustline missing");
  });

  it("returns 400 when the pre-flight trustline check reports a missing USDC trustline", async () => {
    vi.mocked(assertRequiredTrustlines).mockRejectedValueOnce(
      new MissingTrustlineError(["USDC"])
    );
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "deposit" },
        method: "POST",
        body: {
          walletAddress: PUBKEY,
          vaultId: "blend-usdc-fixed",
          amount: "10",
          riskAcknowledged: true,
        },
      }),
      res
    );
    expect(res.statusCode).toBe(400);
    expectErrorResponse(res, expect.stringContaining("Missing USDC trustline"));
    // The check short-circuits, so nothing is simulated for a wallet that
    // cannot hold the asset and no builder error is ever reached.
    expect(buildDepositTx).not.toHaveBeenCalled();
  });

  it("checks the depositing wallet's trustlines before building the tx", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "deposit" },
        method: "POST",
        body: {
          walletAddress: PUBKEY,
          vaultId: "blend-usdc-fixed",
          amount: "10",
          riskAcknowledged: true,
        },
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(assertRequiredTrustlines).toHaveBeenCalledWith(
      PUBKEY,
      expect.anything(),
      "USDC"
    );
    const checkedAt = vi.mocked(assertRequiredTrustlines).mock
      .invocationCallOrder[0];
    const builtAt = vi.mocked(buildDepositTx).mock.invocationCallOrder[0];
    expect(checkedAt).toBeDefined();
    expect(builtAt).toBeDefined();
    expect(checkedAt!).toBeLessThan(builtAt!);
  });
});

describe("POST /api/v1/tx/withdraw", () => {
  it("returns 400 when shares is missing", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "withdraw" },
        method: "POST",
        body: { walletAddress: PUBKEY, vaultId: "v" },
      }),
      res
    );
    expect(res.statusCode).toBe(400);
    expectErrorResponse(
      res,
      "shares: Invalid input: expected string, received undefined"
    );
  });

  it("builds the withdraw transaction", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "withdraw" },
        method: "POST",
        body: {
          walletAddress: PUBKEY,
          vaultId: "blend-usdc-fixed",
          shares: "5",
        },
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      xdr: "WITHDRAW_XDR",
      fee: "100",
      simulationResult: "49500000",
    });
    assertSchemaResponse(
      "POST /api/v1/tx/withdraw",
      res.body,
      SimulatedTransactionResponseSchema
    );
  });

  it("accepts and forwards min_usdc_out in withdraw request", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "withdraw" },
        method: "POST",
        body: {
          walletAddress: PUBKEY,
          vaultId: "blend-usdc-fixed",
          shares: "5",
          min_usdc_out: "4.8",
        },
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(buildWithdrawTx).toHaveBeenCalledWith(
      "blend-usdc-fixed",
      PUBKEY,
      "5",
      expect.anything(),
      "4.8"
    );
  });

  it("returns 400 when the wallet is missing required trustlines", async () => {
    vi.mocked(assertRequiredTrustlines).mockRejectedValueOnce(
      new MissingTrustlineError(["USDC", "MUSDC"])
    );
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "withdraw" },
        method: "POST",
        body: {
          walletAddress: PUBKEY,
          vaultId: "blend-usdc-fixed",
          shares: "5",
        },
      }),
      res
    );
    expect(res.statusCode).toBe(400);
    expectErrorResponse(
      res,
      expect.stringContaining("Missing required trustlines: USDC, MUSDC")
    );
    expect(buildWithdrawTx).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/tx/withdraw-assets", () => {
  const body = {
    walletAddress: PUBKEY,
    vaultId: "blend-usdc-fixed",
    assets: "5",
    max_shares_in: "5.1",
  };

  it("returns 400 when assets is missing", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "withdraw-assets" },
        method: "POST",
        body: { walletAddress: PUBKEY, vaultId: "v" },
      }),
      res
    );
    expect(res.statusCode).toBe(400);
    expectErrorResponse(
      res,
      "assets: Invalid input: expected string, received undefined"
    );
    expect(buildWithdrawAssetsTx).not.toHaveBeenCalled();
  });

  it("builds the exact-USDC withdraw transaction with the supplied share cap", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "withdraw-assets" },
        method: "POST",
        body,
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      xdr: "WITHDRAW_ASSETS_XDR",
      fee: "100",
      simulationResult: "49500000",
    });
    assertSchemaResponse(
      "POST /api/v1/tx/withdraw-assets",
      res.body,
      SimulatedTransactionResponseSchema
    );
    expect(buildWithdrawAssetsTx).toHaveBeenCalledWith(
      "blend-usdc-fixed",
      PUBKEY,
      "5",
      "5.1",
      expect.anything()
    );
  });

  it("returns 400 when the wallet is missing required trustlines", async () => {
    vi.mocked(assertRequiredTrustlines).mockRejectedValueOnce(
      new MissingTrustlineError(["USDC"])
    );
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "withdraw-assets" },
        method: "POST",
        body,
      }),
      res
    );
    expect(res.statusCode).toBe(400);
    expect(buildWithdrawAssetsTx).not.toHaveBeenCalled();
  });

  it("rejects GET with 405", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({ query: { action: "withdraw-assets" }, method: "GET" }),
      res
    );
    expect(res.statusCode).toBe(405);
  });
});

describe("POST /api/v1/tx/add-trustline", () => {
  it("returns 400 without a wallet address", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "add-trustline" },
        method: "POST",
        body: {},
      }),
      res
    );
    expect(res.statusCode).toBe(400);
  });

  it("returns the trustline XDR", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "add-trustline" },
        method: "POST",
        body: { walletAddress: PUBKEY },
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ xdr: "TRUST_XDR" });
    assertSchemaResponse(
      "POST /api/v1/tx/add-trustline",
      res.body,
      TrustlineTransactionResponseSchema
    );
  });
});

describe("POST /api/v1/tx/cancel-migration", () => {
  it("returns 400 without a vault", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "cancel-migration" },
        method: "POST",
        body: { walletAddress: PUBKEY },
      }),
      res
    );
    expect(res.statusCode).toBe(400);
  });

  it("returns the unsigned cancel transaction", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "cancel-migration" },
        method: "POST",
        body: { walletAddress: PUBKEY, vaultId: "meridian-usdc" },
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ xdr: "CANCEL_XDR", fee: "100" });
  });

  it("rejects GET with 405", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({ query: { action: "cancel-migration" }, method: "GET" }),
      res
    );
    expect(res.statusCode).toBe(405);
  });
});

describe("POST /api/v1/tx/submit", () => {
  it("returns 400 without an xdr", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "submit" },
        method: "POST",
        body: {},
      }),
      res
    );
    expect(res.statusCode).toBe(400);
  });

  it("submits and returns the tx hash", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "submit" },
        method: "POST",
        body: { xdr: "SIGNED" },
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      hash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      status: "SUCCESS",
    });
    assertSchemaResponse(
      "POST /api/v1/tx/submit",
      res.body,
      SubmitResponseSchema
    );
  });
});

describe("POST /api/v1/tx/submit rejections", () => {
  it.each([
    [new TransactionExpiredError(), 409, "TX_EXPIRED"],
    [new OnChainFailureError(undefined, "txBadAuth"), 422, "TX_FAILED"],
  ] as const)("answers %s with %i and code %s", async (err, status, code) => {
    vi.mocked(submitTx).mockRejectedValueOnce(err);
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "submit" },
        method: "POST",
        body: { xdr: "SIGNED" },
      }),
      res
    );
    expect(res.statusCode).toBe(status);
    expect(res.body).toMatchObject({ code });
  });
});

describe("POST /api/v1/tx/submit Idempotency-Key", () => {
  const send = async (headers: Record<string, string>) => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "submit" },
        method: "POST",
        headers,
        body: { xdr: "SIGNED" },
      }),
      res
    );
    return res;
  };

  it("submits once for a repeated key and replays the hash", async () => {
    const headers = { "idempotency-key": "vercel-submit-1" };

    const first = await send(headers);
    const replay = await send(headers);

    expect(replay.statusCode).toBe(first.statusCode);
    expect(replay.body).toEqual({
      hash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      status: "SUCCESS",
    });
    expect(submitTx).toHaveBeenCalledTimes(1);
  });

  it("rejects a malformed key with 400 before submitting", async () => {
    const res = await send({ "idempotency-key": "not a valid key" });
    expect(res.statusCode).toBe(400);
    expect(submitTx).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/tx/[action] action validation", () => {
  it("rejects prototype property names like constructor with 404", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "constructor" },
        method: "POST",
        body: { status: 204, body: { anything: true } },
      }),
      res
    );
    expect(res.statusCode).toBe(404);
    expectErrorResponse(res, "Unknown action");
  });

  it("rejects prototype property names like toString with 404", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "toString" },
        method: "POST",
        body: {},
      }),
      res
    );
    expect(res.statusCode).toBe(404);
    expectErrorResponse(res, "Unknown action");
  });

  it("rejects unknown action names with 404", async () => {
    const res = makeRes();
    await txHandler(
      fakeReq({
        query: { action: "unknown" },
        method: "POST",
        body: {},
      }),
      res
    );
    expect(res.statusCode).toBe(404);
    expectErrorResponse(res, "Unknown action");
  });
});

describe("GET /api/v1/vaults", () => {
  it("returns the vault list with the mainnet cache header (APP_NETWORK default in tests)", async () => {
    const res = makeRes();
    await vaultsHandler(fakeReq({ method: "GET" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.headers["Cache-Control"]).toBe(
      "public, s-maxage=60, stale-while-revalidate=300"
    );
    expect(res.body).toMatchObject({
      vaults: [{ id: "blend-usdc-fixed" }],
      recommendedVaultId: "blend-usdc-fixed",
      cached: false,
    });
    assertSchemaResponse(
      "GET /api/v1/vaults",
      res.body,
      VaultListResponseSchema
    );
  });

  it("rejects non-GET methods with 405", async () => {
    const res = makeRes();
    await vaultsHandler(fakeReq({ method: "POST" }), res);
    expect(res.statusCode).toBe(405);
    expect(res.headers["Allow"]).toBe("GET");
    expect(fetchAllVaults).not.toHaveBeenCalled();
  });

  it("reports cached: true when served from cache", async () => {
    vi.mocked(fetchVaultsWithCache).mockResolvedValueOnce({
      vaults: [
        {
          id: "blend-usdc-fixed",
          protocol: "blend",
          asset: "USDC",
          name: "Blend USDC",
          label: "Blend",
          apy: 5,
          tvl: 1000,
          userBalance: 0,
          riskLevel: "safe",
        },
      ],
      cached: true,
    });
    const res = makeRes();
    await vaultsHandler(fakeReq({ method: "GET" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      cached: true,
    });
    assertSchemaResponse(
      "GET /api/v1/vaults",
      res.body,
      VaultListResponseSchema
    );
  });
});

describe("GET /api/v1/vaults?view=state and ?view=history", () => {
  it("serves the coordinator vault state without a session", async () => {
    const res = makeRes();
    await vaultsHandler(
      fakeReq({ method: "GET", query: { view: "state" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.headers["Cache-Control"]).toBe(
      "public, s-maxage=10, stale-while-revalidate=30"
    );
    expect(res.body).toMatchObject({ adapterId: "CADAPTER", paused: false });
    assertSchemaResponse(
      "GET /api/v1/vaults?view=state",
      res.body,
      VaultStateResponseSchema
    );
    expect(verifyAdminMock).not.toHaveBeenCalled();
  });

  it("serves the admin action history without a session", async () => {
    const res = makeRes();
    await vaultsHandler(
      fakeReq({
        method: "GET",
        query: { view: "history", vaultId: "meridian-usdc" },
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.headers["Cache-Control"]).toBe(
      "public, s-maxage=30, stale-while-revalidate=120"
    );
    expect(res.body).toMatchObject({
      vaultId: "meridian-usdc",
      actions: [],
      nextCursor: null,
    });
    assertSchemaResponse(
      "GET /api/v1/vaults?view=history",
      res.body,
      AdminHistoryResponseSchema
    );
    expect(verifyAdminMock).not.toHaveBeenCalled();
  });

  it("requires a vaultId for the history view", async () => {
    const res = makeRes();
    await vaultsHandler(
      fakeReq({ method: "GET", query: { view: "history" } }),
      res
    );
    expect(res.statusCode).toBe(400);
    expectErrorResponse(res, "vaultId is required");
  });

  it("rejects a repeated cursor for the history view", async () => {
    const res = makeRes();
    await vaultsHandler(
      fakeReq({
        method: "GET",
        query: {
          view: "history",
          vaultId: "meridian-usdc",
          cursor: ["a", "b"],
        },
      }),
      res
    );
    expect(res.statusCode).toBe(400);
    expectErrorResponse(res, "Invalid cursor");
  });
});

describe("GET /api/v1/vaults/:vaultId", () => {
  it("returns a vault with the same cache header as the list endpoint", async () => {
    vi.mocked(fetchAllVaults).mockResolvedValueOnce([
      {
        id: "meridian-usdc",
        protocol: "meridian",
        asset: "USDC",
        name: "Meridian",
        label: "USDC Vault",
        apy: 5,
        tvl: 1000,
        userBalance: 0,
        riskLevel: "safe",
      },
    ]);
    const res = makeRes();
    await vaultDetailHandler(
      fakeReq({ method: "GET", query: { vaultId: "meridian-usdc" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    assertSchemaResponse(
      "GET /api/v1/vaults/:vaultId",
      res.body,
      VaultDetailResponseSchema
    );

    // Both vault reads must share one per-network cache policy — a detail
    // response cached while the list is fresh (or vice versa) is the #1051 bug.
    const listRes = makeRes();
    await vaultsHandler(fakeReq({ method: "GET" }), listRes);
    expect(res.headers["Cache-Control"]).toBe(
      "public, s-maxage=60, stale-while-revalidate=300"
    );
    expect(res.headers["Cache-Control"]).toBe(listRes.headers["Cache-Control"]);
  });

  it("leaves error responses uncached", async () => {
    const res = makeRes();
    await vaultDetailHandler(
      fakeReq({ method: "GET", query: { vaultId: "unknown-vault" } }),
      res
    );
    expect(res.statusCode).toBe(404);
    expect(res.headers["Cache-Control"]).toBeUndefined();
  });

  it("rejects non-GET methods with 405", async () => {
    const res = makeRes();
    await vaultDetailHandler(
      fakeReq({ method: "POST", query: { vaultId: "meridian-usdc" } }),
      res
    );
    expect(res.statusCode).toBe(405);
    expect(res.headers["Allow"]).toBe("GET");
    expect(fetchAllVaults).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/positions/:publicKey", () => {
  it("rejects a malformed public key with 400", async () => {
    const res = makeRes();
    await positionsHandler(
      fakeReq({ method: "GET", query: { publicKey: "too-short" } }),
      res
    );
    expect(res.statusCode).toBe(400);
    expect(resolvePositions).not.toHaveBeenCalled();
  });

  it("rejects non-GET methods with 405", async () => {
    const res = makeRes();
    await positionsHandler(
      fakeReq({ method: "POST", query: { publicKey: PUBKEY } }),
      res
    );
    expect(res.statusCode).toBe(405);
    expect(res.headers["Allow"]).toBe("GET");
    expect(resolvePositions).not.toHaveBeenCalled();
  });

  it("returns the resolved positions for a valid key", async () => {
    const res = makeRes();
    await positionsHandler(
      fakeReq({ method: "GET", query: { publicKey: PUBKEY } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      positions: [
        {
          vaultId: "blend-usdc-fixed",
          shares: 1,
          deposited: 1,
          earned: 0,
          entryTime: 0,
        },
      ],
    });
    assertSchemaResponse(
      "GET /api/v1/positions/:publicKey",
      res.body,
      PositionsResponseSchema
    );
    expect(resolvePositions).toHaveBeenCalledOnce();
  });

  it("omits ETag and does not cache partial position reads", async () => {
    vi.mocked(resolvePositions).mockImplementationOnce(
      async (_publicKey, _network, options) => {
        options?.onVaultError?.(new Error("vault RPC down"));
        return [];
      }
    );

    const partial = makeRes();
    await positionsHandler(
      fakeReq({ method: "GET", query: { publicKey: PUBKEY } }),
      partial
    );
    expect(partial.statusCode).toBe(200);
    expect(partial.headers.ETag).toBeUndefined();
    expect(partial.body).toMatchObject({ incomplete: true });

    const complete = makeRes();
    await positionsHandler(
      fakeReq({ method: "GET", query: { publicKey: PUBKEY } }),
      complete
    );
    expect(resolvePositions).toHaveBeenCalledTimes(2);
    expect(complete.headers.ETag).toMatch(/^"[a-f0-9]{64}"$/);
  });

  it("returns 503 when every vault read fails", async () => {
    vi.mocked(resolvePositions).mockImplementationOnce(
      async (_publicKey, _network, options) => {
        options?.onVaultError?.(new Error("vault RPC down"));
        throw new Error("vault RPC down");
      }
    );

    const res = makeRes();
    await positionsHandler(
      fakeReq({ method: "GET", query: { publicKey: PUBKEY } }),
      res
    );
    expect(res.statusCode).toBe(503);
    expectErrorResponse(res, "Failed to read positions", "SERVICE_UNAVAILABLE");
    expect(res.headers.ETag).toBeUndefined();
  });

  it("returns 304 for a matching If-None-Match value", async () => {
    const first = makeRes();
    await positionsHandler(
      fakeReq({ method: "GET", query: { publicKey: PUBKEY } }),
      first
    );
    const second = makeRes();
    await positionsHandler(
      fakeReq({
        method: "GET",
        query: { publicKey: PUBKEY },
        headers: { "if-none-match": first.headers.ETag },
      }),
      second
    );
    expect(second.statusCode).toBe(304);
    expect(second.headers.ETag).toBe(first.headers.ETag);
    expect(second.body).toBeUndefined();
  });

  it("refresh=true bypasses the cached positions", async () => {
    await positionsHandler(
      fakeReq({ method: "GET", query: { publicKey: PUBKEY } }),
      makeRes()
    );
    await positionsHandler(
      fakeReq({
        method: "GET",
        query: { publicKey: PUBKEY, refresh: "true" },
      }),
      makeRes()
    );
    expect(resolvePositions).toHaveBeenCalledTimes(2);
  });

  it("returns 503 when the Blend read throws", async () => {
    vi.mocked(resolvePositions).mockRejectedValueOnce(new Error("rpc down"));
    const res = makeRes();
    await positionsHandler(
      fakeReq({ method: "GET", query: { publicKey: PUBKEY } }),
      res
    );
    expect(res.statusCode).toBe(503);
    expectErrorResponse(res, "Failed to read positions");
  });
});

describe("GET /api/v1/positions/:publicKey/history", () => {
  it("rejects a malformed public key with 400", async () => {
    const res = makeRes();
    await positionHistoryHandler(
      fakeReq({ method: "GET", query: { publicKey: "too-short" } }),
      res
    );
    expect(res.statusCode).toBe(400);
    expect(getPositionHistory).not.toHaveBeenCalled();
  });

  it("rejects non-GET methods with 405", async () => {
    const res = makeRes();
    await positionHistoryHandler(
      fakeReq({ method: "POST", query: { publicKey: PUBKEY } }),
      res
    );
    expect(res.statusCode).toBe(405);
    expect(res.headers["Allow"]).toBe("GET");
  });

  it("returns the stored snapshots, uncached", async () => {
    const snapshot = {
      timestamp: 1_000,
      totalValue: 10,
      totalEarned: 1,
      vaults: [
        {
          vaultId: "blend-usdc-fixed",
          protocol: "blend",
          value: 10,
          earned: 1,
        },
      ],
    };
    vi.mocked(getPositionHistory).mockResolvedValueOnce([snapshot]);
    const res = makeRes();
    await positionHistoryHandler(
      fakeReq({ method: "GET", query: { publicKey: PUBKEY, days: "7" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      publicKey: PUBKEY,
      days: 7,
      snapshots: [snapshot],
    });
    assertSchemaResponse(
      "GET /api/v1/positions/:publicKey/history",
      res.body,
      PositionHistoryResponseSchema
    );
    expect(res.headers["Cache-Control"]).toBe("no-store");
  });

  it("rejects an invalid days value with 400", async () => {
    const res = makeRes();
    await positionHistoryHandler(
      fakeReq({ method: "GET", query: { publicKey: PUBKEY, days: "abc" } }),
      res
    );
    expect(res.statusCode).toBe(400);
  });

  it("returns 503 when the store read fails", async () => {
    vi.mocked(getPositionHistory).mockRejectedValueOnce(
      new Error("redis down")
    );
    const res = makeRes();
    await positionHistoryHandler(
      fakeReq({ method: "GET", query: { publicKey: PUBKEY } }),
      res
    );
    expect(res.statusCode).toBe(503);
    expectErrorResponse(res, "Failed to read position history");
  });
});

describe("GET /api/v1/keepers/snapshot", () => {
  it("rejects requests without the cron bearer token", async () => {
    const res = makeRes();
    await keepersHandler(
      fakeReq({ query: { action: "snapshot" }, method: "POST", headers: {} }),
      res
    );
    expect(res.statusCode).toBe(401);
    expect(runPositionSnapshotKeeper).not.toHaveBeenCalled();
  });

  it("runs the snapshot keeper for authorized cron calls", async () => {
    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "snapshot" },
        method: "POST",
        headers: { authorization: "Bearer cron-secret" },
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ tracked: 2, recorded: 2 });
    expect(runPositionSnapshotKeeper).toHaveBeenCalledOnce();
  });

  it("returns 200 with failures in body when a user's snapshot fails (transient RPC hiccup does not fail the run)", async () => {
    vi.mocked(runPositionSnapshotKeeper).mockResolvedValueOnce({
      network: "testnet",
      tracked: 1,
      processed: 1,
      recorded: 0,
      skipped: 0,
      failures: [{ publicKey: PUBKEY, error: "rpc down" }],
      hasMore: false,
      nextCursor: null,
      deadlineReached: false,
    });
    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "snapshot" },
        method: "POST",
        headers: { authorization: "Bearer cron-secret" },
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    const body = res.body as { failures: Array<{ error: string }> };
    expect(body.failures).toHaveLength(1);
    expect(body.failures[0]?.error).toBe("rpc down");
  });
});

describe("GET /api/v1/keepers/accrue", () => {
  it("rejects requests without the cron bearer token", async () => {
    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "accrue" },
        method: "GET",
        headers: {},
      }),
      res
    );

    expect(res.statusCode).toBe(401);
    expect(runBlendAccrualKeeper).not.toHaveBeenCalled();
  });

  it("still rate-limits requests that fail auth, not just successful ones", async () => {
    // Regression test: rate-limiting must run before auth, not after.
    // Unauthenticated/wrong-token spam that returns 401 before the limiter
    // ever runs would be completely unbounded, since 401 responses would
    // never count toward the limit.
    resetRateLimitForTesting();
    const ip = "203.0.113.50";
    let lastRes = makeRes();
    for (let i = 0; i < 101; i++) {
      lastRes = makeRes();
      await keepersHandler(
        fakeReq({
          query: { action: "accrue" },
          method: "GET",
          headers: { "x-forwarded-for": ip },
        }),
        lastRes
      );
    }

    expect(lastRes.statusCode).toBe(429);
    resetRateLimitForTesting();
  });

  it("runs the accrual keeper for authorized cron calls", async () => {
    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "accrue" },
        method: "GET",
        headers: { authorization: "Bearer cron-secret" },
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ successes: [{ hash: "HASH" }] });
    expect(runBlendAccrualKeeper).toHaveBeenCalledOnce();
    expect(recordKeeperHeartbeat).toHaveBeenCalledWith(
      expect.anything(),
      "accrual",
      expect.any(String),
      expect.anything()
    );
  });

  it("returns 500 when a submission fails so the cron run is observable", async () => {
    vi.mocked(runBlendAccrualKeeper).mockResolvedValueOnce({
      network: "testnet",
      startedAt: "2026-08-06T00:00:00.000Z",
      finishedAt: "2026-08-06T00:00:01.000Z",
      discoveredAdapters: 1,
      blendAdapters: 1,
      successes: [],
      skipped: [],
      failures: [
        {
          vaultId: "meridian-usdc",
          adapterId: "CADAPTER",
          stage: "submit",
          attempts: 3,
          transient: true,
          error: "try again later",
        },
      ],
    });

    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "accrue" },
        method: "GET",
        headers: { authorization: "Bearer cron-secret" },
      }),
      res
    );

    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({
      failures: [{ vaultId: "meridian-usdc", error: "try again later" }],
    });
    expect(recordKeeperHeartbeat).not.toHaveBeenCalled();
  });

  it("redacts an unexpected keeper-run error instead of leaking it raw", async () => {
    vi.mocked(runBlendAccrualKeeper).mockRejectedValueOnce(
      new Error("connect ECONNREFUSED https://rpc.internal.example:443")
    );

    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "accrue" },
        method: "GET",
        headers: { authorization: "Bearer cron-secret" },
      }),
      res
    );

    expect(res.statusCode).toBe(500);
    expectErrorResponse(res, "Keeper operation failed");
  });

  describe("without CRON_SECRET configured", () => {
    const savedVercelEnv = process.env.VERCEL_ENV;
    const savedNodeEnv = process.env.NODE_ENV;

    beforeEach(() => {
      delete process.env.CRON_SECRET;
    });

    afterEach(() => {
      process.env.CRON_SECRET = "cron-secret";
      if (savedVercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = savedVercelEnv;
      if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = savedNodeEnv;
    });

    it("fails closed (503) when VERCEL_ENV is production, regardless of NODE_ENV", async () => {
      // Vercel serverless functions don't reliably set NODE_ENV=production
      // the way traditional Node apps do; VERCEL_ENV is the platform's own
      // signal. NODE_ENV is deliberately left unset here to prove the gate
      // no longer depends on it.
      delete process.env.NODE_ENV;
      process.env.VERCEL_ENV = "production";

      const res = makeRes();
      await keepersHandler(
        fakeReq({
          query: { action: "accrue" },
          method: "GET",
          headers: {},
        }),
        res
      );

      expect(res.statusCode).toBe(503);
      expect(runBlendAccrualKeeper).not.toHaveBeenCalled();
    });

    it("permits unauthenticated calls outside production (local dev)", async () => {
      delete process.env.VERCEL_ENV;
      delete process.env.NODE_ENV;

      const res = makeRes();
      await keepersHandler(
        fakeReq({
          query: { action: "accrue" },
          method: "GET",
          headers: {},
        }),
        res
      );

      expect(res.statusCode).toBe(200);
      expect(runBlendAccrualKeeper).toHaveBeenCalledOnce();
    });

    it("fails closed (503) on preview deployments too, unlike simple rate-limit relaxation elsewhere", async () => {
      // This endpoint triggers real signed transactions off the keeper's
      // funded account, unlike middleware.ts's rate-limit fallback, so an
      // unauthenticated preview caller could drain that account by spamming
      // the endpoint. Preview deploys have their own public URL, so this
      // must not be treated as equivalent to local dev.
      process.env.VERCEL_ENV = "preview";

      const res = makeRes();
      await keepersHandler(
        fakeReq({
          query: { action: "accrue" },
          method: "GET",
          headers: {},
        }),
        res
      );

      expect(res.statusCode).toBe(503);
      expect(runBlendAccrualKeeper).not.toHaveBeenCalled();
    });
  });
});

describe("GET /api/v1/keepers/alert", () => {
  it("rejects requests without the cron bearer token", async () => {
    const res = makeRes();
    await keepersHandler(
      fakeReq({ query: { action: "alert" }, method: "GET", headers: {} }),
      res
    );

    expect(res.statusCode).toBe(401);
    expect(runAlertKeeper).not.toHaveBeenCalled();
  });

  it("reports disabled instead of a noisy 500 when the alert webhook isn't configured", async () => {
    delete process.env.MERIDIAN_ALERT_WEBHOOK_URL;
    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "alert" },
        method: "GET",
        headers: { authorization: "Bearer cron-secret" },
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ status: "disabled" });
    expect(runAlertKeeper).not.toHaveBeenCalled();
  });

  it("runs the alert keeper for authorized cron calls", async () => {
    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "alert" },
        method: "GET",
        headers: { authorization: "Bearer cron-secret" },
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ vaultsChecked: 1, alertsSent: [] });
    expect(runAlertKeeper).toHaveBeenCalledOnce();
  });

  it("returns 500 when an alert send fails so the cron run is observable", async () => {
    vi.mocked(runAlertKeeper).mockResolvedValueOnce({
      network: "testnet",
      startedAt: "2026-08-06T00:00:00.000Z",
      finishedAt: "2026-08-06T00:00:01.000Z",
      vaultsChecked: 1,
      alertsSent: [],
      failures: [
        {
          vaultId: "meridian-usdc",
          vaultContractId: "CVAULT",
          stage: "send",
          attempts: 3,
          error: "alert webhook request failed with HTTP 500",
        },
      ],
    });

    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "alert" },
        method: "GET",
        headers: { authorization: "Bearer cron-secret" },
      }),
      res
    );

    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({
      failures: [{ vaultId: "meridian-usdc" }],
    });
  });

  it("redacts an unexpected keeper-run error instead of leaking it raw", async () => {
    vi.mocked(runAlertKeeper).mockRejectedValueOnce(
      new Error("connect ECONNREFUSED https://rpc.internal.example:443")
    );

    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "alert" },
        method: "GET",
        headers: { authorization: "Bearer cron-secret" },
      }),
      res
    );

    expect(res.statusCode).toBe(500);
    expectErrorResponse(res, "Keeper operation failed");
  });
});

describe("GET /api/v1/keepers/rebalance", () => {
  it("reports disabled instead of a noisy 500 when the migration secret key isn't configured", async () => {
    delete process.env.MERIDIAN_MIGRATION_KEEPER_SECRET_KEY;
    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "rebalance" },
        method: "GET",
        headers: { authorization: "Bearer cron-secret" },
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ status: "disabled" });
    expect(runMigrationKeeper).not.toHaveBeenCalled();
  });

  it("rejects requests without the cron bearer token", async () => {
    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "rebalance" },
        method: "GET",
        headers: {},
      }),
      res
    );

    expect(res.statusCode).toBe(401);
    expect(runMigrationKeeper).not.toHaveBeenCalled();
  });

  it("still rate-limits requests that fail auth, not just successful ones", async () => {
    // Same regression as the accrue keeper's equivalent test, higher
    // stakes here: this endpoint holds full vault admin authority.
    resetRateLimitForTesting();
    const ip = "203.0.113.51";
    let lastRes = makeRes();
    for (let i = 0; i < 101; i++) {
      lastRes = makeRes();
      await keepersHandler(
        fakeReq({
          query: { action: "rebalance" },
          method: "GET",
          headers: { "x-forwarded-for": ip },
        }),
        lastRes
      );
    }

    expect(lastRes.statusCode).toBe(429);
    resetRateLimitForTesting();
  });

  it("runs the migration keeper for authorized cron calls", async () => {
    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "rebalance" },
        method: "GET",
        headers: { authorization: "Bearer cron-secret" },
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      skipped: [
        { vaultId: "meridian-usdc", reason: "current rate unavailable" },
      ],
    });
    expect(runMigrationKeeper).toHaveBeenCalledOnce();
    expect(recordKeeperHeartbeat).toHaveBeenCalledWith(
      expect.anything(),
      "migration",
      expect.any(String),
      expect.anything()
    );
  });

  it("returns 500 when a migration fails so the cron run is observable", async () => {
    vi.mocked(runMigrationKeeper).mockResolvedValueOnce({
      network: "testnet",
      startedAt: "2026-08-06T00:00:00.000Z",
      finishedAt: "2026-08-06T00:00:01.000Z",
      discoveredVaults: 1,
      migrations: [],
      skipped: [],
      failures: [
        {
          vaultId: "meridian-usdc",
          adapterId: "CDEFINDEXADAPTER",
          stage: "submit",
          attempts: 3,
          transient: true,
          error: "try again later",
        },
      ],
    });

    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "rebalance" },
        method: "GET",
        headers: { authorization: "Bearer cron-secret" },
      }),
      res
    );

    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({
      failures: [{ vaultId: "meridian-usdc", error: "try again later" }],
    });
    expect(recordKeeperHeartbeat).not.toHaveBeenCalled();
  });

  it("redacts an unexpected keeper-run error instead of leaking it raw", async () => {
    vi.mocked(runMigrationKeeper).mockRejectedValueOnce(
      new Error("connect ECONNREFUSED https://rpc.internal.example:443")
    );

    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "rebalance" },
        method: "GET",
        headers: { authorization: "Bearer cron-secret" },
      }),
      res
    );

    expect(res.statusCode).toBe(500);
    expectErrorResponse(res, "Keeper operation failed");
  });
});

describe("GET /api/v1/keepers/health", () => {
  it("needs the admin session, not the cron bearer token", async () => {
    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "health" },
        method: "GET",
        headers: {},
      }),
      res
    );

    expect(res.statusCode).toBe(200);
  });

  it("reports both keepers with their health flag and interval", async () => {
    vi.mocked(getKeeperHeartbeat).mockImplementation(async (_store, id) =>
      id === "accrual" ? Date.now() : null
    );
    vi.mocked(isKeeperHealthy).mockImplementation((id) => id === "accrual");

    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "health" },
        method: "GET",
        headers: {},
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    const body = res.body as { keepers: Array<Record<string, unknown>> };
    expect(body.keepers.length).toBeGreaterThanOrEqual(4);
    expect(body.keepers.find((k) => k.id === "accrual")).toMatchObject({
      healthy: true,
    });
    expect(body.keepers.find((k) => k.id === "migration")).toMatchObject({
      healthy: false,
      lastSuccessMs: null,
    });
    expect(body.keepers.find((k) => k.id === "snapshot")).toMatchObject({
      healthy: false,
      lastSuccessMs: null,
    });
    expect(body.keepers.find((k) => k.id === "ttl")).toMatchObject({
      healthy: false,
      lastSuccessMs: null,
    });
  });

  it("returns 503 when the upstream rate limiter fails", async () => {
    vi.mocked(checkRateLimit).mockRejectedValueOnce(
      new Error("Upstash timeout")
    );

    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "health" },
        method: "GET",
        headers: {},
      }),
      res
    );

    expect(res.statusCode).toBe(503);
    expectErrorResponse(res, "Rate limiter unavailable; refusing to run");
  });
});

describe("GET /api/v1/admin/vault-state", () => {
  it("returns 503 when the upstream rate limiter fails", async () => {
    vi.mocked(checkRateLimit).mockRejectedValueOnce(
      new Error("Upstash timeout")
    );

    const res = makeRes();
    await adminHandler(
      fakeReq({
        query: { resource: "vault-state" },
        method: "GET",
        headers: {},
      }),
      res
    );

    expect(res.statusCode).toBe(503);
    expectErrorResponse(res, "Rate limiter unavailable; refusing to run");
  });

  it("is public — no cron bearer token required", async () => {
    const res = makeRes();
    await adminHandler(
      fakeReq({
        query: { resource: "vault-state" },
        method: "GET",
        headers: {},
      }),
      res
    );

    expect(res.statusCode).toBe(200);
  });

  it("refuses a request without a valid admin session", async () => {
    verifyAdminMock.mockResolvedValueOnce({
      status: 401,
      body: { error: "Admin authentication required" },
    });

    const res = makeRes();
    await adminHandler(
      fakeReq({
        query: { resource: "vault-state" },
        method: "GET",
        headers: {},
      }),
      res
    );

    expect(res.statusCode).toBe(401);
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(fetchCoordinatorState).not.toHaveBeenCalled();
  });

  it("returns the coordinator vault's on-chain state", async () => {
    const res = makeRes();
    await adminHandler(
      fakeReq({
        query: { resource: "vault-state" },
        method: "GET",
        headers: {},
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      protocol: "blend",
      adapterId: "CADAPTER",
      totalShares: 1000,
      totalAssets: 1050,
      paused: false,
    });
    assertSchemaResponse(
      "GET /api/v1/admin/vault-state",
      res.body,
      VaultStateResponseSchema
    );
  });

  it("returns 503 when the on-chain read fails", async () => {
    vi.mocked(fetchCoordinatorState).mockRejectedValueOnce(
      new Error("rpc unavailable")
    );

    const res = makeRes();
    await adminHandler(
      fakeReq({
        query: { resource: "vault-state" },
        method: "GET",
        headers: {},
      }),
      res
    );

    expect(res.statusCode).toBe(503);
  });

  it("rejects non-GET methods with 405", async () => {
    const res = makeRes();
    await adminHandler(
      fakeReq({
        query: { resource: "vault-state" },
        method: "POST",
        headers: {},
      }),
      res
    );

    expect(res.statusCode).toBe(405);
    expect(res.headers["Allow"]).toBe("GET");
    expect(fetchCoordinatorState).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/admin/governance", () => {
  const req = (method = "GET") =>
    fakeReq({ query: { resource: "governance" }, method, headers: {} });

  it("returns 503 when the upstream rate limiter fails", async () => {
    vi.mocked(checkRateLimit).mockRejectedValueOnce(new Error("timeout"));
    const res = makeRes();
    await adminHandler(req(), res);
    expect(res.statusCode).toBe(503);
    expectErrorResponse(res, "Rate limiter unavailable; refusing to run");
  });

  it.each([401, 403])("refuses a non-admin with %i", async (status) => {
    verifyAdminMock.mockResolvedValueOnce({
      status,
      body: { error: "denied" },
    });
    const res = makeRes();
    await adminHandler(req(), res);
    expect(res.statusCode).toBe(status);
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(fetchGovernanceState).not.toHaveBeenCalled();
  });

  it("returns the governance state, never cached", async () => {
    const res = makeRes();
    await adminHandler(req(), res);
    expect(res.statusCode).toBe(200);
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(res.body).toMatchObject({ migration: null, pendingAdmin: null });
  });

  it("rejects non-GET methods with 405", async () => {
    const res = makeRes();
    await adminHandler(req("POST"), res);
    expect(res.statusCode).toBe(405);
    expect(res.headers["Allow"]).toBe("GET");
    expect(fetchGovernanceState).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/admin/treasury", () => {
  const req = (method: string, query: Record<string, string> = {}) =>
    fakeReq({
      query: { resource: "treasury", ...query },
      method,
      headers: {},
    });

  it("returns 503 when the upstream rate limiter fails", async () => {
    vi.mocked(checkRateLimit).mockRejectedValueOnce(new Error("timeout"));
    const res = makeRes();
    await adminHandler(req("GET"), res);
    expect(res.statusCode).toBe(503);
    expectErrorResponse(res, "Rate limiter unavailable; refusing to run");
  });

  it("refuses a request without a valid admin session", async () => {
    verifyAdminMock.mockResolvedValueOnce({
      status: 401,
      body: { error: "Admin authentication required" },
    });
    const res = makeRes();
    await adminHandler(req("GET"), res);
    expect(res.statusCode).toBe(401);
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(fetchTreasurySummary).not.toHaveBeenCalled();
  });

  it("returns the treasury summary, never cached", async () => {
    const res = makeRes();
    await adminHandler(req("GET", { startLedger: "10" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(res.body).toMatchObject({ treasury: "GTREASURY" });
    expect(fetchTreasurySummary).toHaveBeenCalledWith(
      expect.objectContaining({ startLedger: 10 })
    );
  });

  it("rejects non-GET methods with 405", async () => {
    const res = makeRes();
    await adminHandler(req("POST"), res);
    expect(res.statusCode).toBe(405);
    expect(res.headers["Allow"]).toBe("GET");
    expect(fetchTreasurySummary).not.toHaveBeenCalled();
  });
});

describe("GET/POST /api/v1/keepers/doctor", () => {
  const prevCronSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimitForTesting();
    process.env.CRON_SECRET = "test-cron-secret";
  });

  afterEach(() => {
    if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCronSecret;
  });

  it("requires cron bearer auth", async () => {
    const res = makeRes();
    await keepersHandler(
      fakeReq({ query: { action: "doctor" }, method: "GET" }),
      res
    );
    expect(res.statusCode).toBe(401);
  });

  it("returns 200 with structured report when all checks pass", async () => {
    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "doctor" },
        method: "GET",
        headers: { authorization: "Bearer test-cron-secret" },
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(res.body).toMatchObject({
      keeper: "migration",
      status: "pass",
      ok: true,
    });
    expect(runKeeperDoctor).toHaveBeenCalledWith(
      expect.objectContaining({ keeper: "migration" })
    );
  });

  it("returns 503 with structured report when doctor checks fail", async () => {
    vi.mocked(runKeeperDoctor).mockResolvedValueOnce({
      keeper: "migration",
      network: "testnet",
      checkedAt: "2026-11-20T00:00:00.000Z",
      status: "fail",
      ok: false,
      checks: [
        {
          id: "vault_admin_match",
          status: "fail",
          summary: "Signer does not match vault admin",
          remediation: "Use the vault admin key.",
        },
      ],
      blockedReasons: [
        "vault_admin_match: Signer does not match vault admin (Use the vault admin key.)",
      ],
    });

    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "doctor", keeper: "migration" },
        method: "GET",
        headers: { authorization: "Bearer test-cron-secret" },
      }),
      res
    );

    expect(res.statusCode).toBe(503);
    expect(res.body).toMatchObject({
      ok: false,
      status: "fail",
    });
  });

  it("returns 400 for an invalid keeper query parameter", async () => {
    const res = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "doctor", keeper: "unknown" },
        method: "GET",
        headers: { authorization: "Bearer test-cron-secret" },
      }),
      res
    );

    expect(res.statusCode).toBe(400);
    expect(runKeeperDoctor).not.toHaveBeenCalled();
  });

  it("supports alert (with probe=webhook) and snapshot targets", async () => {
    const alertRes = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "doctor", keeper: "alert", probe: "webhook" },
        method: "GET",
        headers: { authorization: "Bearer test-cron-secret" },
      }),
      alertRes
    );
    expect(alertRes.statusCode).toBe(200);
    expect(runKeeperDoctor).toHaveBeenCalledWith(
      expect.objectContaining({ keeper: "alert", probeWebhook: true })
    );

    const snapshotRes = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "doctor", keeper: "snapshot" },
        method: "GET",
        headers: { authorization: "Bearer test-cron-secret" },
      }),
      snapshotRes
    );
    expect(snapshotRes.statusCode).toBe(200);
    expect(runKeeperDoctor).toHaveBeenCalledWith(
      expect.objectContaining({ keeper: "snapshot", probeWebhook: false })
    );
  });

  it("records alert heartbeat on clean run and skips when disabled or failing", async () => {
    const prevUrl = process.env.MERIDIAN_ALERT_WEBHOOK_URL;
    try {
      delete process.env.MERIDIAN_ALERT_WEBHOOK_URL;
      const disabledRes = makeRes();
      await keepersHandler(
        fakeReq({
          query: { action: "alert" },
          method: "POST",
          headers: { authorization: "Bearer test-cron-secret" },
        }),
        disabledRes
      );
      expect(disabledRes.statusCode).toBe(200);
      expect(disabledRes.body).toMatchObject({ status: "disabled" });
      expect(recordKeeperHeartbeat).not.toHaveBeenCalled();

      process.env.MERIDIAN_ALERT_WEBHOOK_URL =
        "https://hooks.example.com/alert";
      const okRes = makeRes();
      await keepersHandler(
        fakeReq({
          query: { action: "alert" },
          method: "POST",
          headers: { authorization: "Bearer test-cron-secret" },
        }),
        okRes
      );
      expect(okRes.statusCode).toBe(200);
      expect(recordKeeperHeartbeat).toHaveBeenCalledWith(
        expect.anything(),
        "alert",
        expect.any(String),
        expect.anything()
      );
    } finally {
      if (prevUrl === undefined) delete process.env.MERIDIAN_ALERT_WEBHOOK_URL;
      else process.env.MERIDIAN_ALERT_WEBHOOK_URL = prevUrl;
    }
  });

  it("records snapshot heartbeat only when failures is empty", async () => {
    const okRes = makeRes();
    await keepersHandler(
      fakeReq({
        query: { action: "snapshot" },
        method: "POST",
        headers: { authorization: "Bearer test-cron-secret" },
      }),
      okRes
    );
    expect(okRes.statusCode).toBe(200);
    expect(recordKeeperHeartbeat).toHaveBeenCalledWith(
      expect.anything(),
      "snapshot",
      expect.any(String),
      expect.anything()
    );
  });

  it("answers 503 and records no heartbeat when rebalance returns blocked: true", async () => {
    const prevKey = process.env.MERIDIAN_MIGRATION_KEEPER_SECRET_KEY;
    process.env.MERIDIAN_MIGRATION_KEEPER_SECRET_KEY = "SKEY";
    vi.mocked(runMigrationKeeper).mockResolvedValueOnce({
      network: "testnet",
      startedAt: "2026-11-20T00:00:00.000Z",
      finishedAt: "2026-11-20T00:00:01.000Z",
      discoveredVaults: 0,
      migrations: [],
      skipped: [],
      failures: [],
      blocked: true,
      blockedReasons: ["vault_admin_match: mismatch"],
    });

    try {
      const res = makeRes();
      await keepersHandler(
        fakeReq({
          query: { action: "rebalance" },
          method: "POST",
          headers: { authorization: "Bearer test-cron-secret" },
        }),
        res
      );

      // A blocked run did nothing, so the scheduler must see a failure.
      expect(res.statusCode).toBe(503);
      expect(res.body).toMatchObject({ blocked: true });
      expect(recordKeeperHeartbeat).not.toHaveBeenCalled();
    } finally {
      if (prevKey === undefined)
        delete process.env.MERIDIAN_MIGRATION_KEEPER_SECRET_KEY;
      else process.env.MERIDIAN_MIGRATION_KEEPER_SECRET_KEY = prevKey;
    }
  });
});

describe("GET /api/v1/admin/history", () => {
  it("returns the history page for a valid admin session", async () => {
    const res = makeRes();
    await adminHandler(
      fakeReq({
        query: { resource: "history", vaultId: "meridian-usdc" },
        method: "GET",
        headers: { authorization: "Bearer token" },
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.headers["Cache-Control"]).toBe("no-store");
    assertSchemaResponse(
      "GET /api/v1/admin/history",
      res.body,
      AdminHistoryResponseSchema
    );
    expect(verifyAdminMock).toHaveBeenCalledWith(
      expect.any(String),
      "Bearer token"
    );
  });

  it("refuses a request without a valid admin session", async () => {
    verifyAdminMock.mockResolvedValueOnce({
      status: 403,
      body: { error: "Admin access required" },
    });

    const res = makeRes();
    await adminHandler(
      fakeReq({
        query: { resource: "history", vaultId: "meridian-usdc" },
        method: "GET",
        headers: {},
      }),
      res
    );

    expect(res.statusCode).toBe(403);
    expect(res.headers["Cache-Control"]).toBe("no-store");
  });
});

describe("POST /api/v1/admin/challenge and /verify", () => {
  it.each(["challenge", "verify"])(
    "rejects GET on %s with 405",
    async (resource) => {
      const res = makeRes();
      await adminHandler(
        fakeReq({ query: { resource }, method: "GET", headers: {} }),
        res
      );
      expect(res.statusCode).toBe(405);
      expect(res.headers["Allow"]).toBe("POST");
    }
  );

  it("requires an address to issue a challenge", async () => {
    const res = makeRes();
    await adminHandler(
      fakeReq({
        query: { resource: "challenge" },
        method: "POST",
        headers: {},
        body: {},
      }),
      res
    );
    expect(res.statusCode).toBe(400);
    expectErrorResponse(res, "address is required");
  });

  it("issues a challenge for a valid address", async () => {
    const res = makeRes();
    await adminHandler(
      fakeReq({
        query: { resource: "challenge" },
        method: "POST",
        headers: {},
        body: { address: Keypair.random().publicKey() },
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ challenge: expect.any(String) });
  });

  it("requires the address, challenge and signature to verify", async () => {
    const res = makeRes();
    await adminHandler(
      fakeReq({
        query: { resource: "verify" },
        method: "POST",
        headers: {},
        body: { address: "G" },
      }),
      res
    );
    expect(res.statusCode).toBe(400);
  });
});
