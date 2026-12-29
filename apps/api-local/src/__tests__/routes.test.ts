import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Fastify from "fastify";
import {
  Account,
  Asset,
  Keypair,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { APP_NETWORK } from "@meridian/shared";
import { InMemoryRateLimitStore } from "@meridian/api-core";
import { registerRateLimit } from "../rate-limit.js";
import { positionsRoute } from "../routes/positions.js";
import { txRoute } from "../routes/tx.js";
import { vaultsRoute } from "../routes/vaults.js";

vi.mock("@meridian/stellar-sdk-helpers", async (importOriginal) => {
  // Keep the real error classes: api-core narrows on `instanceof`, so a
  // stubbed class would stop behaving like the error it maps to an HTTP status.
  const actual =
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>();
  const fetchAllVaultsMock = vi.fn();
  return {
    ContractSimulationError: actual.ContractSimulationError,
    TransactionExpiredError: actual.TransactionExpiredError,
    StaleSequenceError: actual.StaleSequenceError,
    InsufficientFeeError: actual.InsufficientFeeError,
    InsufficientXlmError: actual.InsufficientXlmError,
    OnChainFailureError: actual.OnChainFailureError,
    InvalidTransactionError: actual.InvalidTransactionError,
    TransactionOutcomeUnknownError: actual.TransactionOutcomeUnknownError,
    MissingTrustlineError: actual.MissingTrustlineError,
    resolvePositions: vi.fn(),
    getLatestLedgerSequence: vi.fn(async () => 100),
    buildDepositTx: vi.fn(),
    buildWithdrawTx: vi.fn(),
    buildWithdrawAssetsTx: vi.fn(),
    buildAddTrustlineTx: vi.fn(),
    buildSetPausedTx: vi.fn(),
    buildCancelMigrationTx: vi.fn(),
    // Prices the slippage floor when a build request omits its minimum.
    quoteVaultAction: vi.fn(async ({ action }: { action: string }) => ({
      action,
      grossAssets: "10",
      performanceFee: "0",
      treasuryShares: "0",
      availableLiquidity: null,
      depositCapHeadroom: null,
      maxWithdrawable: null,
      isLiquidityExceeded: false,
      networkFee: null,
      ledger: 100,
      recommendedMinimum: action === "deposit" ? "9.9" : "4.9",
      slippageBps: 50,
    })),
    submitTx: vi.fn(),
    getTxStatus: vi.fn(),
    fetchAllVaults: fetchAllVaultsMock,
    fetchVaultsWithCache: vi.fn(async (...args: unknown[]) => ({
      vaults: await fetchAllVaultsMock(...args),
      cached: false,
    })),
    selectBestVault: vi.fn(),
    isVaultCacheWarm: vi.fn(() => false),
    KNOWN_POOLS: {
      mainnet: {
        "blend-usdc-fixed": {
          id: "blend-usdc-fixed",
          name: "Blend Capital",
          protocol: "blend",
          label: "Fixed Pool",
          asset: "USDC",
        },
        "meridian-usdc": {
          id: "meridian-usdc",
          name: "Meridian",
          protocol: "meridian",
          label: "USDC Vault",
          asset: "USDC",
        },
      },
      testnet: {
        "meridian-usdc": {
          id: "meridian-usdc",
          name: "Meridian",
          protocol: "meridian",
          label: "USDC Vault",
          asset: "USDC",
        },
      },
    },
    // api-core now calls this on the deposit/withdraw build path. Without a
    // stub it resolved to `undefined` and threw, turning five route cases into
    // 500s instead of their expected statuses.
    assertRequiredTrustlines: vi.fn().mockResolvedValue(undefined),
    // Same trap: the positions handler imports these three, and a missing
    // export throws instead of resolving to undefined, turning its 200 into a 503.
    consoleLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    loadPositionSnapshotStore: vi.fn(() => ({})),
    recordPositionSnapshot: vi.fn(async () => true),
    getPositionHistory: vi.fn(async () => []),
    // The history handler reads these two at call time, so the mock has to
    // carry them or every request through that route throws.
    HISTORY_DEFAULT_DAYS: 30,
    HISTORY_MAX_DAYS: 90,
  };
});

import {
  getLatestLedgerSequence,
  resolvePositions,
  buildDepositTx,
  buildWithdrawTx,
  buildWithdrawAssetsTx,
  buildAddTrustlineTx,
  buildSetPausedTx,
  buildCancelMigrationTx,
  quoteVaultAction,
  submitTx,
  getTxStatus,
  StaleSequenceError,
  fetchAllVaults,
  selectBestVault,
  getPositionHistory,
} from "@meridian/stellar-sdk-helpers";
import { resetPositionReadCacheForTesting } from "@meridian/api-core";

const WALLET = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

function buildApp() {
  const app = Fastify({ logger: false });
  app.get("/health", async () => ({ status: "ok" }));
  app.register(positionsRoute, { prefix: "/api/v1/positions" });
  app.register(txRoute, { prefix: "/api/v1/tx" });
  app.register(vaultsRoute, { prefix: "/api/v1/vaults" });
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetPositionReadCacheForTesting();
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
  vi.stubEnv("UPSTASH_REDIS_REST_KV_REST_API_URL", "");
  vi.stubEnv("UPSTASH_REDIS_REST_KV_REST_API_TOKEN", "");
  vi.mocked(getLatestLedgerSequence).mockResolvedValue(100);
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /health", () => {
  it("returns 200 with status ok", async () => {
    const app = buildApp();
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "ok" });
  });
});

describe("GET /api/v1/positions/:publicKey", () => {
  it("returns 200 with positions from the SDK", async () => {
    const app = buildApp();
    const pos = [
      {
        vaultId: "blend-usdc-fixed",
        shares: 10,
        deposited: 10,
        earned: 0,
        entryTime: 0,
      },
    ];
    vi.mocked(resolvePositions).mockResolvedValue(pos);

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/positions/${WALLET}`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ positions: pos });
    expect(res.headers.etag).toMatch(/^"[a-f0-9]{64}"$/);
  });

  it("returns 304 for a matching If-None-Match header", async () => {
    const app = buildApp();
    vi.mocked(resolvePositions).mockResolvedValue([]);
    const first = await app.inject({
      method: "GET",
      url: `/api/v1/positions/${WALLET}`,
    });
    const second = await app.inject({
      method: "GET",
      url: `/api/v1/positions/${WALLET}`,
      headers: { "if-none-match": first.headers.etag as string },
    });
    expect(second.statusCode).toBe(304);
    expect(second.headers.etag).toBe(first.headers.etag);
    expect(resolvePositions).toHaveBeenCalledOnce();
  });

  it("returns 503 when every vault read fails", async () => {
    const app = buildApp();
    vi.mocked(resolvePositions).mockImplementationOnce(
      async (_publicKey, _network, options) => {
        options?.onVaultError?.(new Error("vault RPC down"));
        throw new Error("vault RPC down");
      }
    );

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/positions/${WALLET}`,
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "Failed to read positions" });
    expect(res.headers.etag).toBeUndefined();
  });

  it("omits ETag and does not cache partial position reads", async () => {
    const app = buildApp();
    vi.mocked(resolvePositions)
      .mockImplementationOnce(async (_publicKey, _network, options) => {
        options?.onVaultError?.(new Error("vault RPC down"));
        return [];
      })
      .mockResolvedValueOnce([]);

    const partial = await app.inject({
      method: "GET",
      url: `/api/v1/positions/${WALLET}`,
    });
    expect(partial.statusCode).toBe(200);
    expect(partial.headers.etag).toBeUndefined();
    expect(partial.json()).toMatchObject({ incomplete: true });

    const complete = await app.inject({
      method: "GET",
      url: `/api/v1/positions/${WALLET}`,
    });
    expect(resolvePositions).toHaveBeenCalledTimes(2);
    expect(complete.headers.etag).toMatch(/^"[a-f0-9]{64}"$/);
  });

  it("accepts refresh=true to bypass the cached positions", async () => {
    const app = buildApp();
    vi.mocked(resolvePositions).mockResolvedValue([]);
    await app.inject({
      method: "GET",
      url: `/api/v1/positions/${WALLET}`,
    });
    await app.inject({
      method: "GET",
      url: `/api/v1/positions/${WALLET}?refresh=true`,
    });
    expect(resolvePositions).toHaveBeenCalledTimes(2);
  });

  it("returns 400 for an invalid public key", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/positions/not-a-key",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toHaveProperty("error");
  });

  it("returns 503 when the SDK throws", async () => {
    const app = buildApp();
    vi.mocked(resolvePositions).mockRejectedValue(new Error("RPC down"));
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/positions/${WALLET}`,
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toHaveProperty("error");
  });
});

describe("GET /api/v1/positions/:publicKey/history", () => {
  const snapshot = { timestamp: 1, totalValue: 10, totalEarned: 1, vaults: [] };

  it("returns 200 with the snapshots and the default window", async () => {
    const app = buildApp();
    vi.mocked(getPositionHistory).mockResolvedValue([snapshot] as never);

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/positions/${WALLET}/history`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ days: 30, snapshots: [snapshot] });
  });

  it("forwards the days query parameter", async () => {
    const app = buildApp();
    vi.mocked(getPositionHistory).mockResolvedValue([] as never);

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/positions/${WALLET}/history?days=7`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ days: 7 });
    expect(vi.mocked(getPositionHistory).mock.calls[0]?.[3]).toBe(7);
  });

  it("returns 400 for a non-integer days value", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/positions/${WALLET}/history?days=abc`,
    });
    expect(res.statusCode).toBe(400);
    expect(getPositionHistory).not.toHaveBeenCalled();
  });

  it("returns 503 when the history read throws", async () => {
    const app = buildApp();
    vi.mocked(getPositionHistory).mockRejectedValue(new Error("redis down"));

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/positions/${WALLET}/history`,
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toHaveProperty("error");
  });
});

describe("POST /api/v1/tx/deposit", () => {
  const validBody = {
    walletAddress: WALLET,
    vaultId: "blend-usdc-fixed",
    amount: "10",
    riskAcknowledged: true,
  };

  it("returns 200 with xdr and fee from the SDK", async () => {
    const app = buildApp();
    vi.mocked(buildDepositTx).mockResolvedValue({
      xdr: "TXXDR",
      fee: "100",
      simulationResult: "95000000",
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/deposit",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validBody),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ xdr: "TXXDR", fee: "100" });
  });

  it("builds once for a repeated Idempotency-Key and replays the response", async () => {
    const app = buildApp();
    vi.mocked(buildDepositTx).mockClear();
    vi.mocked(buildDepositTx).mockResolvedValue({
      xdr: "TXXDR",
      fee: "100",
      simulationResult: "95000000",
    });
    const request = () =>
      app.inject({
        method: "POST",
        url: "/api/v1/tx/deposit",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "local-deposit-1",
        },
        body: JSON.stringify(validBody),
      });

    const first = await request();
    const replay = await request();

    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(first.json());
    expect(buildDepositTx).toHaveBeenCalledTimes(1);
  });

  it("rejects a reused Idempotency-Key with a different body", async () => {
    const app = buildApp();
    vi.mocked(buildDepositTx).mockResolvedValue({
      xdr: "TXXDR",
      fee: "100",
      simulationResult: "95000000",
    });
    const post = (amount: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/tx/deposit",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "local-deposit-2",
        },
        body: JSON.stringify({ ...validBody, amount }),
      });

    await post("10");
    expect((await post("11")).statusCode).toBe(409);
  });

  it("forwards min_shares_out when provided", async () => {
    const app = buildApp();
    vi.mocked(buildDepositTx).mockResolvedValue({
      xdr: "TXXDR",
      fee: "100",
      simulationResult: "95000000",
    });

    await app.inject({
      method: "POST",
      url: "/api/v1/tx/deposit",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...validBody, min_shares_out: "9.5" }),
    });
    expect(buildDepositTx).toHaveBeenCalledWith(
      "blend-usdc-fixed",
      WALLET,
      "10",
      expect.anything(),
      "9.5"
    );
  });

  it("returns 400 when walletAddress is missing", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/deposit",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ vaultId: "blend-usdc-fixed", amount: "10" }),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toHaveProperty("error");
  });

  it("returns 400 when amount does not match the decimal pattern", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/deposit",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...validBody, amount: "not-a-number" }),
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 500 when the SDK throws a simulation error", async () => {
    const app = buildApp();
    vi.mocked(buildDepositTx).mockRejectedValue(
      new Error("Simulation failed: HostError")
    );

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/deposit",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validBody),
    });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toHaveProperty("error");
  });
});

describe("POST /api/v1/tx/withdraw", () => {
  const validBody = {
    walletAddress: WALLET,
    vaultId: "blend-usdc-fixed",
    shares: "5",
  };

  it("returns 200 with xdr and fee from the SDK", async () => {
    const app = buildApp();
    vi.mocked(buildWithdrawTx).mockResolvedValue({
      xdr: "WITHDRAWXDR",
      fee: "100",
      simulationResult: "49500000",
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/withdraw",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validBody),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ xdr: "WITHDRAWXDR", fee: "100" });
  });

  it("forwards min_usdc_out when provided", async () => {
    const app = buildApp();
    vi.mocked(buildWithdrawTx).mockResolvedValue({
      xdr: "WITHDRAWXDR",
      fee: "100",
      simulationResult: "49500000",
    });

    await app.inject({
      method: "POST",
      url: "/api/v1/tx/withdraw",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...validBody, min_usdc_out: "4.9" }),
    });
    expect(buildWithdrawTx).toHaveBeenCalledWith(
      "blend-usdc-fixed",
      WALLET,
      "5",
      expect.anything(),
      "4.9"
    );
  });

  it("returns 400 for a missing shares field", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/withdraw",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        walletAddress: WALLET,
        vaultId: "blend-usdc-fixed",
      }),
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 500 when the SDK throws", async () => {
    const app = buildApp();
    vi.mocked(buildWithdrawTx).mockRejectedValue(new Error("withdraw failed"));

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/withdraw",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validBody),
    });
    expect(res.statusCode).toBe(500);
  });
});

describe("POST /api/v1/tx/withdraw-assets", () => {
  const validBody = {
    walletAddress: WALLET,
    vaultId: "blend-usdc-fixed",
    assets: "5",
    max_shares_in: "5.1",
  };

  it("returns 200 with xdr and fee from the SDK", async () => {
    const app = buildApp();
    vi.mocked(buildWithdrawAssetsTx).mockResolvedValue({
      xdr: "WITHDRAWASSETSXDR",
      fee: "100",
      simulationResult: "50000000",
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/withdraw-assets",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validBody),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      xdr: "WITHDRAWASSETSXDR",
      simulationResult: "50000000",
    });
    expect(buildWithdrawAssetsTx).toHaveBeenCalledWith(
      "blend-usdc-fixed",
      WALLET,
      "5",
      "5.1",
      expect.anything()
    );
  });

  it("returns 400 for a missing assets field", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/withdraw-assets",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        walletAddress: WALLET,
        vaultId: "blend-usdc-fixed",
      }),
    });
    expect(res.statusCode).toBe(400);
    expect(buildWithdrawAssetsTx).not.toHaveBeenCalled();
  });

  it("returns 500 when the SDK throws", async () => {
    const app = buildApp();
    vi.mocked(buildWithdrawAssetsTx).mockRejectedValue(new Error("boom"));

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/withdraw-assets",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validBody),
    });
    expect(res.statusCode).toBe(500);
  });
});

describe("POST /api/v1/tx/set-paused", () => {
  const body = {
    walletAddress: WALLET,
    vaultId: "meridian-usdc",
    paused: true,
  };
  const post = (app: ReturnType<typeof buildApp>, payload: unknown) =>
    app.inject({
      method: "POST",
      url: "/api/v1/tx/set-paused",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

  it("returns 200 with the unsigned transaction from the SDK", async () => {
    const app = buildApp();
    vi.mocked(buildSetPausedTx).mockResolvedValue({
      xdr: "PAUSEXDR",
      fee: "100",
    });

    const res = await post(app, body);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ xdr: "PAUSEXDR", fee: "100" });
    expect(buildSetPausedTx).toHaveBeenCalledWith(
      "meridian-usdc",
      WALLET,
      true,
      expect.anything()
    );
  });

  it("returns 400 when paused is not a boolean", async () => {
    const app = buildApp();
    const res = await post(app, { ...body, paused: "yes" });
    expect(res.statusCode).toBe(400);
  });

  it("returns 500 when the SDK throws", async () => {
    const app = buildApp();
    vi.mocked(buildSetPausedTx).mockRejectedValue(
      new Error("vault lookup failed")
    );
    const res = await post(app, body);
    expect(res.statusCode).toBe(500);
  });

  it("answers 405 for a GET", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/tx/set-paused",
    });
    expect(res.statusCode).toBe(405);
  });
});

describe("POST /api/v1/tx/cancel-migration", () => {
  const post = (app: ReturnType<typeof buildApp>, payload: unknown) =>
    app.inject({
      method: "POST",
      url: "/api/v1/tx/cancel-migration",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

  it("returns 200 with the unsigned transaction from the SDK", async () => {
    const app = buildApp();
    vi.mocked(buildCancelMigrationTx).mockResolvedValue({
      xdr: "CANCELXDR",
      fee: "100",
    });
    const res = await post(app, {
      walletAddress: WALLET,
      vaultId: "meridian-usdc",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ xdr: "CANCELXDR", fee: "100" });
  });

  it("returns 400 without a vault id", async () => {
    const res = await post(buildApp(), { walletAddress: WALLET });
    expect(res.statusCode).toBe(400);
  });

  it("returns 500 when the SDK throws", async () => {
    vi.mocked(buildCancelMigrationTx).mockRejectedValue(new Error("boom"));
    const res = await post(buildApp(), {
      walletAddress: WALLET,
      vaultId: "meridian-usdc",
    });
    expect(res.statusCode).toBe(500);
  });

  it("answers 405 for a GET", async () => {
    const res = await buildApp().inject({
      method: "GET",
      url: "/api/v1/tx/cancel-migration",
    });
    expect(res.statusCode).toBe(405);
  });
});

describe("GET /api/v1/tx/:hash", () => {
  const HASH = "ab".repeat(32);

  it("returns 200 with the status from the SDK", async () => {
    vi.mocked(getTxStatus).mockResolvedValue({
      hash: HASH,
      status: "SUCCESS",
    } as never);
    const res = await buildApp().inject({
      method: "GET",
      url: `/api/v1/tx/${HASH}`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "SUCCESS", hash: HASH });
  });

  it("returns 400 for a malformed hash", async () => {
    const res = await buildApp().inject({
      method: "GET",
      url: "/api/v1/tx/not-a-hash",
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 500 when the SDK throws", async () => {
    vi.mocked(getTxStatus).mockRejectedValue(new Error("rpc down"));
    const res = await buildApp().inject({
      method: "GET",
      url: `/api/v1/tx/${HASH}`,
    });
    expect(res.statusCode).toBe(500);
  });
});

describe("POST /api/v1/tx/add-trustline", () => {
  it("returns 200 with xdr from the SDK", async () => {
    const app = buildApp();
    vi.mocked(buildAddTrustlineTx).mockResolvedValue({ xdr: "TRUSTLINEXDR" });

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/add-trustline",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ walletAddress: WALLET }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ xdr: "TRUSTLINEXDR" });
  });

  it("returns 400 for an invalid walletAddress", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/add-trustline",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ walletAddress: "bad-address" }),
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 500 when the SDK throws", async () => {
    const app = buildApp();
    vi.mocked(buildAddTrustlineTx).mockRejectedValue(
      new Error("trustline build failed")
    );

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/add-trustline",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ walletAddress: WALLET }),
    });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toHaveProperty("error");
  });
});

describe("POST /api/v1/tx/submit", () => {
  it("returns 200 with the submit result from the SDK", async () => {
    const app = buildApp();
    vi.mocked(submitTx).mockResolvedValue({
      hash: "abc123",
      status: "SUCCESS",
      ledger: 42,
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/submit",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ xdr: "SIGNEDXDR" }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      hash: "abc123",
      status: "SUCCESS",
      ledger: 42,
    });
  });

  it("returns 400 for an empty xdr string", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/submit",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ xdr: "" }),
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 500 when the SDK throws", async () => {
    const app = buildApp();
    vi.mocked(submitTx).mockRejectedValue(new Error("submit failed"));

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/submit",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ xdr: "SIGNEDXDR" }),
    });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toHaveProperty("error");
  });

  it("answers a stale sequence with 409 and TX_STALE", async () => {
    const app = buildApp();
    vi.mocked(submitTx).mockRejectedValue(new StaleSequenceError());

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/submit",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ xdr: "SIGNEDXDR" }),
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "TX_STALE" });
  });
});

describe("POST /api/v1/tx/quote", () => {
  const body = {
    action: "deposit",
    walletAddress: WALLET,
    vaultId: "blend-usdc-fixed",
    amount: "10",
  };

  it("returns 200 with the quote from the SDK", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/quote",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      action: "deposit",
      recommendedMinimum: "9.9",
    });
  });

  it("returns 400 when a deposit quote has no amount", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/quote",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, amount: undefined }),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toHaveProperty("error");
  });

  it("returns 500 and hides the cause when the quote simulation fails", async () => {
    const app = buildApp();
    vi.mocked(quoteVaultAction).mockRejectedValueOnce(new Error("rpc down"));
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tx/quote",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({
      error: "Failed to simulate transaction quote",
    });
  });

  it("rejects GET with 405", async () => {
    const app = buildApp();
    const res = await app.inject({ method: "GET", url: "/api/v1/tx/quote" });
    expect(res.statusCode).toBe(405);
    expect(res.headers.allow).toBe("POST");
  });
});

describe("GET /api/v1/vaults", () => {
  it("returns 200 with vault list and recommendedVaultId", async () => {
    const app = buildApp();
    const vault = { id: "blend-usdc-fixed", asset: "USDC", apy: 0.05 };
    vi.mocked(fetchAllVaults).mockResolvedValue([vault] as never);
    vi.mocked(selectBestVault).mockReturnValue(vault as never);

    const res = await app.inject({ method: "GET", url: "/api/v1/vaults" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toHaveProperty("vaults");
    expect(body).toHaveProperty("recommendedVaultId", "blend-usdc-fixed");
    expect(body).toHaveProperty("updatedAt");
  });

  it("sets recommendedVaultId to null when no best vault is found", async () => {
    const app = buildApp();
    vi.mocked(fetchAllVaults).mockResolvedValue([] as never);
    vi.mocked(selectBestVault).mockReturnValue(undefined as never);

    const res = await app.inject({ method: "GET", url: "/api/v1/vaults" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ recommendedVaultId: null });
  });

  it("returns 500 when vault fetch fails", async () => {
    const app = buildApp();
    vi.mocked(fetchAllVaults).mockRejectedValue(new Error("fetch failed"));

    const res = await app.inject({ method: "GET", url: "/api/v1/vaults" });
    expect(res.statusCode).toBe(500);
  });

  it("rejects non-GET methods with 405", async () => {
    const app = buildApp();
    const res = await app.inject({ method: "POST", url: "/api/v1/vaults" });
    expect(res.statusCode).toBe(405);
    expect(res.headers.allow).toBe("GET");
    expect(fetchAllVaults).not.toHaveBeenCalled();
  });
});

describe("rate limiting policies", () => {
  function buildLimitedApp(store = new InMemoryRateLimitStore()) {
    const app = Fastify({ logger: false });
    registerRateLimit(app, store);
    app.register(txRoute, { prefix: "/api/v1/tx" });
    app.register(vaultsRoute, { prefix: "/api/v1/vaults" });
    return app;
  }

  function deposit(wallet: string) {
    return {
      method: "POST" as const,
      url: "/api/v1/tx/deposit",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        walletAddress: wallet,
        vaultId: "blend-usdc-fixed",
        amount: "10",
        riskAcknowledged: true,
      }),
    };
  }

  function signedSubmit(signer: Keypair) {
    const tx = new TransactionBuilder(new Account(signer.publicKey(), "1"), {
      fee: "100",
      networkPassphrase: APP_NETWORK.passphrase,
    })
      .addOperation(
        Operation.payment({
          destination: signer.publicKey(),
          asset: Asset.native(),
          amount: "1",
        })
      )
      .setTimeout(30)
      .build();
    tx.sign(signer);
    return {
      method: "POST" as const,
      url: "/api/v1/tx/submit",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ xdr: tx.toXDR() }),
    };
  }

  beforeEach(() => {
    vi.mocked(buildDepositTx).mockResolvedValue({
      xdr: "TXXDR",
      fee: "100",
      simulationResult: "95000000",
    });
    vi.mocked(submitTx).mockResolvedValue({
      hash: "abc123",
      status: "SUCCESS",
      ledger: 42,
    });
  });

  it("blocks a signed wallet after its submit limit even when the IP changes", async () => {
    const app = buildLimitedApp();
    await app.ready();
    const signer = Keypair.random();

    for (let i = 0; i < 5; i++) {
      const res = await app.inject({
        ...signedSubmit(signer),
        remoteAddress: `10.0.0.${i}`,
      });
      expect(res.statusCode).toBe(200);
    }

    const blocked = await app.inject({
      ...signedSubmit(signer),
      remoteAddress: "10.0.1.1",
    });

    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers["ratelimit-limit"]).toBe("5");
    expect(blocked.headers["retry-after"]).toBeDefined();
  });

  it("does not let one wallet block another wallet", async () => {
    const app = buildLimitedApp();
    await app.ready();
    const signer = Keypair.random();
    const otherSigner = Keypair.random();

    for (let i = 0; i < 5; i++) {
      await app.inject({
        ...signedSubmit(signer),
        remoteAddress: `10.1.0.${i}`,
      });
    }

    const blocked = await app.inject({
      ...signedSubmit(signer),
      remoteAddress: "10.1.1.1",
    });
    const allowed = await app.inject({
      ...signedSubmit(otherSigner),
      remoteAddress: "10.1.1.2",
    });

    expect(blocked.statusCode).toBe(429);
    expect(allowed.statusCode).toBe(200);
  });

  it("keeps transaction builds IP-only, ignoring the named wallet", async () => {
    const app = buildLimitedApp();
    await app.ready();

    for (let i = 0; i < 20; i++) {
      const res = await app.inject({
        ...deposit(WALLET),
        remoteAddress: `10.2.0.${i}`,
      });
      expect(res.statusCode).toBe(200);
    }
  });

  it("keeps transaction budgets separate from read budgets and emits headers", async () => {
    vi.stubEnv("RATE_LIMIT_TX_BUILD_LIMIT", "2");
    vi.mocked(fetchAllVaults).mockResolvedValue([] as never);
    const app = buildLimitedApp();
    await app.ready();

    const first = await app.inject(deposit(WALLET));
    expect(first.statusCode).toBe(200);
    expect(first.headers["ratelimit-limit"]).toBe("2");
    expect(first.headers["ratelimit-remaining"]).toBe("1");
    expect(first.headers["ratelimit-policy"]).toBe("2;w=60");

    expect((await app.inject(deposit(WALLET))).statusCode).toBe(200);
    expect((await app.inject(deposit(WALLET))).statusCode).toBe(429);

    const read = await app.inject({ method: "GET", url: "/api/v1/vaults" });
    expect(read.statusCode).toBe(200);
    expect(read.headers["ratelimit-limit"]).toBe("100");
  });
});

describe("GET /api/v1/vaults/:vaultId", () => {
  it("returns 200 with the matching vault", async () => {
    const app = buildApp();
    const vault = { id: "blend-usdc-fixed", apy: 0.05 };
    vi.mocked(fetchAllVaults).mockResolvedValue([vault] as never);

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/vaults/blend-usdc-fixed",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: "blend-usdc-fixed" });
  });

  it("returns 404 for an unknown vault ID without fetching", async () => {
    const app = buildApp();
    vi.mocked(fetchAllVaults).mockResolvedValue([] as never);

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/vaults/unknown",
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toHaveProperty("error");
    expect(fetchAllVaults).not.toHaveBeenCalled();
  });

  it("returns 500 when the SDK throws", async () => {
    const app = buildApp();
    vi.mocked(fetchAllVaults).mockRejectedValue(new Error("fetch failed"));

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/vaults/blend-usdc-fixed",
    });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toHaveProperty("error");
  });

  it("rejects non-GET methods with 405", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/vaults/blend-usdc-fixed",
    });
    expect(res.statusCode).toBe(405);
    expect(res.headers.allow).toBe("GET");
    expect(fetchAllVaults).not.toHaveBeenCalled();
  });
});

describe("method guards on positions routes", () => {
  it.each([
    `/api/v1/positions/${WALLET}`,
    `/api/v1/positions/${WALLET}/history`,
  ])("rejects non-GET methods on %s with 405", async (url) => {
    const app = buildApp();
    const res = await app.inject({ method: "POST", url });
    expect(res.statusCode).toBe(405);
    expect(res.headers.allow).toBe("GET");
    expect(resolvePositions).not.toHaveBeenCalled();
    expect(getPositionHistory).not.toHaveBeenCalled();
  });
});

describe("method guards on tx routes", () => {
  it.each([
    "deposit",
    "withdraw",
    "withdraw-assets",
    "add-trustline",
    "submit",
  ])("rejects GET on /api/v1/tx/%s with 405", async (route) => {
    const app = buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/tx/${route}`,
    });
    expect(res.statusCode).toBe(405);
    expect(res.headers.allow).toBe("POST");
    expect(submitTx).not.toHaveBeenCalled();
  });
});
