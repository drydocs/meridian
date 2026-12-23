import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHash, createHmac } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";

// ---------------------------------------------------------------------------
// Module-level hoisting. These mocks must appear before any `import` of the
// module under test so vitest can intercept the module factory.
// ---------------------------------------------------------------------------

vi.mock("@meridian/stellar-sdk-helpers", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>();
  return {
    ...actual,
    fetchVaultAdmin: vi.fn(async () => ADMIN_ADDRESS),
  };
});

vi.mock("@meridian/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@meridian/shared")>();
  return {
    ...actual,
    APP_NETWORK: { network: "testnet", rpcUrl: "", passphrase: "" },
  };
});

import {
  createAdminChallenge,
  resetAdminAuthForTesting,
  verifyAdmin,
  verifyAdminChallenge,
} from "./admin-auth";
import { fetchVaultAdmin, KNOWN_POOLS } from "@meridian/stellar-sdk-helpers";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

// A random Stellar keypair for all tests. Nothing here reaches the network.
const ADMIN_KEYPAIR = Keypair.random();
const ADMIN_ADDRESS = ADMIN_KEYPAIR.publicKey();

// SEP-53 signature of `message` by `keypair`, base64 encoded. This is the
// format Freighter and current Stellar wallets produce.
function signSep53(keypair: Keypair, message: string): string {
  const digest = createHash("sha256")
    .update(`Stellar Signed Message:\n${message}`)
    .digest();
  return Buffer.from(keypair.sign(digest)).toString("base64");
}

function signChallenge(message: string): string {
  return signSep53(ADMIN_KEYPAIR, message);
}

// A signature over the raw challenge text, which the API must not accept.
function signRawChallenge(message: string): string {
  return Buffer.from(ADMIN_KEYPAIR.sign(Buffer.from(message, "utf8"))).toString(
    "base64"
  );
}

// Build a valid session token by running through the full challenge/verify
// cycle. Returns the `Bearer <token>` authorization header value.
async function buildValidToken(
  address: string = ADMIN_ADDRESS,
  keypair: Keypair = ADMIN_KEYPAIR
): Promise<string> {
  const challengeResult = await createAdminChallenge(address);
  expect(challengeResult.status).toBe(200);
  const { challenge } = challengeResult.body as { challenge: string };

  const sig = signSep53(keypair, challenge);
  const verifyResult = await verifyAdminChallenge({
    address,
    challenge,
    signature: sig,
  });
  expect(verifyResult.status, "verify step must succeed").toBe(200);
  const { token } = verifyResult.body as { token: string };
  return `Bearer ${token}`;
}

// Use the configured testnet coordinator vault contractId so tokens issued
// by buildValidToken() are bound to the same contractId checked by verifyAdmin.
const CONTRACT_ID = KNOWN_POOLS.testnet["meridian-usdc"]!.contractId;

// ---------------------------------------------------------------------------
// Set up environment and reset state between tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  resetAdminAuthForTesting();
  process.env.MERIDIAN_ADMIN_SESSION_SECRET =
    "test-secret-minimum-32-chars-long!!";
  process.env.MERIDIAN_VAULT_CONTRACT_ID = CONTRACT_ID;
  // Ensure we're in "local dev" mode so in-memory store is used.
  delete process.env.VERCEL_ENV;
  vi.clearAllMocks();
  vi.mocked(fetchVaultAdmin).mockResolvedValue(ADMIN_ADDRESS);
});

afterEach(() => {
  delete process.env.MERIDIAN_ADMIN_SESSION_SECRET;
  delete process.env.MERIDIAN_VAULT_CONTRACT_ID;
  delete process.env.VERCEL_ENV;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  vi.unstubAllGlobals();
});

function signedAuthorization(payload: string): string {
  const encoded = Buffer.from(payload, "utf8").toString("base64url");
  const signature = createHmac(
    "sha256",
    process.env.MERIDIAN_ADMIN_SESSION_SECRET!
  )
    .update(encoded)
    .digest("base64url");
  return `Bearer ${encoded}.${signature}`;
}

// ---------------------------------------------------------------------------
// createAdminChallenge
// ---------------------------------------------------------------------------

describe("createAdminChallenge", () => {
  it("returns a challenge string and expiry for a valid Stellar address", async () => {
    const result = await createAdminChallenge(ADMIN_ADDRESS);
    expect(result.status).toBe(200);
    const body = result.body as { challenge: string; expiresAt: number };
    expect(body.challenge).toMatch(/^meridian-admin-v1:/);
    expect(body.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("returns 400 for an invalid address", async () => {
    const result = await createAdminChallenge("not-a-stellar-address");
    expect(result.status).toBe(400);
    expect((result.body as { error: string }).error).toBe(
      "Invalid wallet address"
    );
  });

  it("embeds the address in the challenge string", async () => {
    const result = await createAdminChallenge(ADMIN_ADDRESS);
    const { challenge } = result.body as { challenge: string };
    expect(challenge).toContain(ADMIN_ADDRESS);
  });

  it("returns 503 when deployed but Redis is not configured", async () => {
    process.env.VERCEL_ENV = "production";
    // No Redis env vars are set, so storing the challenge must fail.
    const result = await createAdminChallenge(ADMIN_ADDRESS);
    expect(result.status).toBe(503);
    expect((result.body as { error: string }).error).toBe(
      "Admin authentication unavailable"
    );
  });

  it("uses Redis when a shared challenge store is configured", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://redis.example.com";
    process.env.UPSTASH_REDIS_REST_TOKEN = "redis-token";
    const commands: unknown[][] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const command = JSON.parse(String(init.body)) as unknown[];
        commands.push(command);
        const result =
          command[0] === "GETDEL"
            ? JSON.stringify({
                address: ADMIN_ADDRESS,
                challenge: JSON.parse(String(commands[0]![2])).challenge,
                expiresAt: Math.floor(Date.now() / 1000) + 60,
              })
            : "OK";
        return { ok: true, json: async () => ({ result }) } as Response;
      })
    );

    const result = await createAdminChallenge(ADMIN_ADDRESS);
    const challenge = (result.body as { challenge: string }).challenge;
    const verified = await verifyAdminChallenge({
      address: ADMIN_ADDRESS,
      challenge,
      signature: signChallenge(challenge),
    });
    expect(result.status).toBe(200);
    expect(verified.status).toBe(200);
    expect(commands.map((command) => command[0])).toEqual(["SET", "GETDEL"]);
  });

  it("returns 503 when Redis rejects a challenge write", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://redis.example.com";
    process.env.UPSTASH_REDIS_REST_TOKEN = "redis-token";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false }) as Response)
    );

    const result = await createAdminChallenge(ADMIN_ADDRESS);
    expect(result.status).toBe(503);
  });
});

// ---------------------------------------------------------------------------
// verifyAdminChallenge
// ---------------------------------------------------------------------------

describe("verifyAdminChallenge", () => {
  it("returns a session token when signature and admin check pass", async () => {
    const challengeResult = await createAdminChallenge(ADMIN_ADDRESS);
    const { challenge } = challengeResult.body as { challenge: string };
    const signature = signChallenge(challenge);

    const result = await verifyAdminChallenge({
      address: ADMIN_ADDRESS,
      challenge,
      signature,
    });
    expect(result.status).toBe(200);
    const body = result.body as { token: string; expiresAt: number };
    expect(body.token).toMatch(/^[^.]+\.[^.]+$/);
    expect(body.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("accepts a SEP-53 wallet signature", async () => {
    const challengeResult = await createAdminChallenge(ADMIN_ADDRESS);
    const { challenge } = challengeResult.body as { challenge: string };
    const result = await verifyAdminChallenge({
      address: ADMIN_ADDRESS,
      challenge,
      signature: signChallenge(challenge),
    });
    expect(result.status).toBe(200);
  });

  it("returns 401 for a wrong signature", async () => {
    const challengeResult = await createAdminChallenge(ADMIN_ADDRESS);
    const { challenge } = challengeResult.body as { challenge: string };
    const wrongSignature = Buffer.from(new Uint8Array(64)).toString("base64");

    const result = await verifyAdminChallenge({
      address: ADMIN_ADDRESS,
      challenge,
      signature: wrongSignature,
    });
    expect(result.status).toBe(401);
  });

  it("returns 401 when the challenge has been consumed (replay protection)", async () => {
    const challengeResult = await createAdminChallenge(ADMIN_ADDRESS);
    const { challenge } = challengeResult.body as { challenge: string };
    const signature = signChallenge(challenge);

    await verifyAdminChallenge({
      address: ADMIN_ADDRESS,
      challenge,
      signature,
    });
    // Second attempt with the same challenge must fail.
    const replay = await verifyAdminChallenge({
      address: ADMIN_ADDRESS,
      challenge,
      signature,
    });
    expect(replay.status).toBe(401);
  });

  it("returns 401 for a challenge issued to a different address", async () => {
    const other = Keypair.random();
    const challengeResult = await createAdminChallenge(ADMIN_ADDRESS);
    const { challenge } = challengeResult.body as { challenge: string };
    // Sign with the other key, which does not match the stored record.
    const signature = signSep53(other, challenge);

    const result = await verifyAdminChallenge({
      address: other.publicKey(),
      challenge,
      signature,
    });
    expect(result.status).toBe(401);
  });

  it("returns 401 for an empty input", async () => {
    const result = await verifyAdminChallenge({
      address: "",
      challenge: "",
      signature: "",
    });
    expect(result.status).toBe(401);
  });

  it("returns 401 for a challenge without a nonce", async () => {
    const result = await verifyAdminChallenge({
      address: ADMIN_ADDRESS,
      challenge: "meridian-admin-v1",
      signature: "signature",
    });
    expect(result.status).toBe(401);
  });

  it("returns 401 when the decoded signature is not 64 bytes", async () => {
    const challengeResult = await createAdminChallenge(ADMIN_ADDRESS);
    const { challenge } = challengeResult.body as { challenge: string };
    const result = await verifyAdminChallenge({
      address: ADMIN_ADDRESS,
      challenge,
      signature: Buffer.from("short").toString("base64"),
    });
    expect(result.status).toBe(401);
  });

  it("returns 503 when the admin lookup fails during verification", async () => {
    const challengeResult = await createAdminChallenge(ADMIN_ADDRESS);
    const { challenge } = challengeResult.body as { challenge: string };
    const error = new Error("RPC unavailable");
    vi.mocked(fetchVaultAdmin).mockRejectedValueOnce(error);
    const result = await verifyAdminChallenge({
      address: ADMIN_ADDRESS,
      challenge,
      signature: signChallenge(challenge),
    });
    expect(result.status).toBe(503);
    expect(result.error).toBe(error);
  });

  it("returns 403 when the wallet is not the current vault admin", async () => {
    const notAdmin = Keypair.random();
    vi.mocked(fetchVaultAdmin).mockResolvedValueOnce(ADMIN_ADDRESS);

    const challengeResult = await createAdminChallenge(notAdmin.publicKey());
    const { challenge } = challengeResult.body as { challenge: string };
    const signature = signSep53(notAdmin, challenge);

    // fetchVaultAdmin returns ADMIN_ADDRESS, not notAdmin's key.
    const result = await verifyAdminChallenge({
      address: notAdmin.publicKey(),
      challenge,
      signature,
    });
    expect(result.status).toBe(403);
  });

  it("rejects a signature over the raw challenge text", async () => {
    const challengeResult = await createAdminChallenge(ADMIN_ADDRESS);
    const { challenge } = challengeResult.body as { challenge: string };

    const result = await verifyAdminChallenge({
      address: ADMIN_ADDRESS,
      challenge,
      signature: signRawChallenge(challenge),
    });
    expect(result.status).toBe(401);
  });

  it("returns 503 when MERIDIAN_ADMIN_SESSION_SECRET is shorter than 32 characters", async () => {
    process.env.MERIDIAN_ADMIN_SESSION_SECRET = "x".repeat(31);
    const challengeResult = await createAdminChallenge(ADMIN_ADDRESS);
    const { challenge } = challengeResult.body as { challenge: string };

    const result = await verifyAdminChallenge({
      address: ADMIN_ADDRESS,
      challenge,
      signature: signChallenge(challenge),
    });
    expect(result.status).toBe(503);
  });

  it("returns 503 when MERIDIAN_ADMIN_SESSION_SECRET is absent", async () => {
    delete process.env.MERIDIAN_ADMIN_SESSION_SECRET;
    const challengeResult = await createAdminChallenge(ADMIN_ADDRESS);
    const { challenge } = challengeResult.body as { challenge: string };
    const signature = signChallenge(challenge);

    const result = await verifyAdminChallenge({
      address: ADMIN_ADDRESS,
      challenge,
      signature,
    });
    expect(result.status).toBe(503);
  });
});

// ---------------------------------------------------------------------------
// verifyAdmin
// ---------------------------------------------------------------------------

describe("verifyAdmin", () => {
  it("returns null (authorized) for a valid token when caller matches live admin", async () => {
    const authorization = await buildValidToken();
    const result = await verifyAdmin(CONTRACT_ID, authorization);
    expect(result).toBeNull();
  });

  it("returns 401 when no Authorization header is provided", async () => {
    const result = await verifyAdmin(CONTRACT_ID, undefined);
    expect(result?.status).toBe(401);
  });

  it("returns 401 for a malformed token", async () => {
    const result = await verifyAdmin(CONTRACT_ID, "Bearer not-a-real-token");
    expect(result?.status).toBe(401);
  });

  it("returns 401 for a token with a tampered payload", async () => {
    const authorization = await buildValidToken();
    // Flip one character in the payload segment.
    const [, token] = authorization.split(" ");
    const [payload, sig] = token!.split(".");
    const tampered =
      payload!.slice(0, -1) + (payload!.endsWith("A") ? "B" : "A");
    const result = await verifyAdmin(CONTRACT_ID, `Bearer ${tampered}.${sig}`);
    expect(result?.status).toBe(401);
  });

  it("rejects a valid token without the Bearer prefix", async () => {
    const authorization = await buildValidToken();
    const result = await verifyAdmin(CONTRACT_ID, authorization.slice(7));
    expect(result?.status).toBe(401);
  });

  it("rejects a token sent under another scheme", async () => {
    const authorization = await buildValidToken();
    const result = await verifyAdmin(
      CONTRACT_ID,
      `Basic ${authorization.slice(7)}`
    );
    expect(result?.status).toBe(401);
  });

  it("rejects an expired token", async () => {
    const authorization = signedAuthorization(
      JSON.stringify({ sub: ADMIN_ADDRESS, exp: 1 })
    );
    const result = await verifyAdmin(CONTRACT_ID, authorization);
    expect(result?.status).toBe(401);
  });

  it("rejects a token whose signed payload is not JSON", async () => {
    const result = await verifyAdmin(CONTRACT_ID, signedAuthorization("nope"));
    expect(result?.status).toBe(401);
  });

  it.each([
    JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 60 }),
    JSON.stringify({ sub: ADMIN_ADDRESS }),
    JSON.stringify({
      sub: "not-a-stellar-address",
      exp: Math.floor(Date.now() / 1000) + 60,
    }),
  ])("rejects an invalid session payload: %s", async (payload) => {
    const result = await verifyAdmin(CONTRACT_ID, signedAuthorization(payload));
    expect(result?.status).toBe(401);
  });

  it("returns 403 when the session owner is no longer the vault admin", async () => {
    const authorization = await buildValidToken();
    // Simulate an admin rotation: fetchVaultAdmin now returns a different key.
    vi.mocked(fetchVaultAdmin).mockResolvedValueOnce(
      Keypair.random().publicKey()
    );

    const result = await verifyAdmin(CONTRACT_ID, authorization);
    expect(result?.status).toBe(403);
  });

  it("returns 503 when the on-chain admin lookup fails", async () => {
    const authorization = await buildValidToken();
    const err = new Error("RPC unavailable");
    vi.mocked(fetchVaultAdmin).mockRejectedValueOnce(err);

    const result = await verifyAdmin(CONTRACT_ID, authorization);
    expect(result?.status).toBe(503);
    expect(result?.error).toBe(err);
  });

  it("returns 401 when MERIDIAN_ADMIN_SESSION_SECRET is shorter than 32 characters", async () => {
    const authorization = await buildValidToken();
    process.env.MERIDIAN_ADMIN_SESSION_SECRET = "x".repeat(31);

    const result = await verifyAdmin(CONTRACT_ID, authorization);
    expect(result?.status).toBe(401);
  });

  it("returns 401 when MERIDIAN_ADMIN_SESSION_SECRET is absent", async () => {
    const authorization = await buildValidToken();
    delete process.env.MERIDIAN_ADMIN_SESSION_SECRET;

    const result = await verifyAdmin(CONTRACT_ID, authorization);
    expect(result?.status).toBe(401);
  });

  it("returns 503 promptly when the Upstash challenge store hangs past its timeout", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://upstash.example.com";
    process.env.UPSTASH_REDIS_REST_TOKEN = "secret-token";
    const neverResolvingFetch = vi.fn(
      () => new Promise<Response>(() => {})
    ) as unknown as typeof fetch;

    const start = Date.now();
    const result = await createAdminChallenge(ADMIN_ADDRESS, {
      timeoutMs: 30,
      fetchImpl: neverResolvingFetch,
    });
    const elapsed = Date.now() - start;

    expect(result.status).toBe(503);
    expect(elapsed).toBeLessThan(1_000);
    expect(neverResolvingFetch).toHaveBeenCalledTimes(1);
  });

  it("binds challenge and session to the requested vault when multiple vaults exist", async () => {
    const SECOND_CONTRACT_ID =
      "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
    const original = KNOWN_POOLS.testnet["meridian-usdc"]!;
    KNOWN_POOLS.testnet["meridian-eurc"] = {
      ...original,
      id: "meridian-eurc",
      asset: "EURC",
      contractId: SECOND_CONTRACT_ID,
    };

    try {
      // Missing vault returns 400 when multiple Meridian vaults exist.
      const missing = await createAdminChallenge(ADMIN_ADDRESS);
      expect(missing.status).toBe(400);

      // Unknown vault returns 404.
      const unknown = await createAdminChallenge(ADMIN_ADDRESS, {
        vaultId: "does-not-exist",
      });
      expect(unknown.status).toBe(404);

      // Challenge for the second vault checks the second vault's get_admin().
      const challengeRes = await createAdminChallenge(ADMIN_ADDRESS, {
        vaultId: "meridian-eurc",
      });
      expect(challengeRes.status).toBe(200);
      const { challenge } = challengeRes.body as { challenge: string };

      const verifyRes = await verifyAdminChallenge({
        address: ADMIN_ADDRESS,
        challenge,
        signature: signChallenge(challenge),
        vaultId: "meridian-eurc",
      });
      expect(verifyRes.status).toBe(200);
      expect(fetchVaultAdmin).toHaveBeenCalledWith(
        expect.objectContaining({ contractId: SECOND_CONTRACT_ID })
      );

      const { token } = verifyRes.body as { token: string };
      // Valid for the second vault...
      expect(
        await verifyAdmin(SECOND_CONTRACT_ID, `Bearer ${token}`)
      ).toBeNull();
      // ...and rejected with 403 when presented to the first vault.
      const wrongVault = await verifyAdmin(CONTRACT_ID, `Bearer ${token}`);
      expect(wrongVault?.status).toBe(403);
    } finally {
      delete KNOWN_POOLS.testnet["meridian-eurc"];
    }
  });
});
