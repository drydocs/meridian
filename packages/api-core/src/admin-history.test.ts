import { describe, it, expect, vi, beforeEach } from "vitest";

// APP_NETWORK is a module-level constant resolved from STELLAR_NETWORK at
// import time, so tests switch networks by mutating this shared object rather
// than re-importing the handler.
const appNetwork = vi.hoisted(() => ({
  network: "mainnet",
  rpcUrl: "",
  passphrase: "",
}));

vi.mock("@meridian/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@meridian/shared")>();
  return { ...actual, APP_NETWORK: appNetwork };
});

vi.mock("@meridian/stellar-sdk-helpers", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@meridian/stellar-sdk-helpers")>();
  return {
    ...actual,
    getAdminActionHistoryPage: vi.fn(async () => ({
      actions: [],
      nextCursor: null,
    })),
  };
});

// The session check has its own test file; stub it here so these tests stay
// on the handler contract.
vi.mock("./admin-auth", () => ({
  verifyAdmin: vi.fn(async () => null),
}));

import { STELLAR_NETWORKS } from "@meridian/shared";
import {
  getAdminActionHistoryPage,
  KNOWN_POOLS,
} from "@meridian/stellar-sdk-helpers";
import { InvalidAdminHistoryCursorError } from "@meridian/stellar-sdk-helpers";
import {
  handleGetAdminHistory,
  handleGetProtectedAdminHistory,
} from "./admin-history";
import { verifyAdmin } from "./admin-auth";

function useNetwork(name: "mainnet" | "testnet") {
  Object.assign(appNetwork, STELLAR_NETWORKS[name]);
}

const MAINNET_BLEND_KEY = "ecf788e3-d2ef-4fdd-9ece-8a2d96226ddf";

beforeEach(() => {
  vi.clearAllMocks();
  useNetwork("mainnet");
});

describe("handleGetAdminHistory vault resolution", () => {
  it("resolves meridian-usdc from the mainnet map on mainnet", async () => {
    const result = await handleGetAdminHistory("meridian-usdc");

    expect(result.status).toBe(200);
    expect(getAdminActionHistoryPage).toHaveBeenCalledWith(
      expect.objectContaining({ network: "mainnet" }),
      KNOWN_POOLS.mainnet["meridian-usdc"]!.contractId,
      expect.anything()
    );
  });

  it("resolves meridian-usdc from the testnet map on testnet", async () => {
    // meridian-usdc exists in both maps; the old mainnet-first lookup made the
    // testnet contract unreachable.
    useNetwork("testnet");

    const result = await handleGetAdminHistory("meridian-usdc");

    const testnetContract = KNOWN_POOLS.testnet["meridian-usdc"]!.contractId;
    expect(testnetContract).not.toBe(
      KNOWN_POOLS.mainnet["meridian-usdc"]!.contractId
    );
    expect(result.status).toBe(200);
    expect((result.body as { contractId: string }).contractId).toBe(
      testnetContract
    );
    expect(getAdminActionHistoryPage).toHaveBeenCalledWith(
      expect.objectContaining({ network: "testnet" }),
      testnetContract,
      expect.anything()
    );
  });

  it("does not fall back to a mainnet-only vault on testnet", async () => {
    useNetwork("testnet");

    const result = await handleGetAdminHistory(MAINNET_BLEND_KEY);

    expect(result.status).toBe(404);
    expect(getAdminActionHistoryPage).not.toHaveBeenCalled();
  });

  it("does not fall back to a testnet-only vault on mainnet", async () => {
    const original = KNOWN_POOLS.testnet["meridian-usdc"]!;
    KNOWN_POOLS.testnet["testnet-only"] = { ...original, id: "testnet-only" };
    try {
      const result = await handleGetAdminHistory("testnet-only");

      expect(result.status).toBe(404);
      expect(getAdminActionHistoryPage).not.toHaveBeenCalled();
    } finally {
      delete KNOWN_POOLS.testnet["testnet-only"];
    }
  });
});

describe("handleGetAdminHistory upstream bounds", () => {
  it("caps pages and sets a time budget on the Horizon scan", async () => {
    await handleGetAdminHistory("meridian-usdc");

    expect(getAdminActionHistoryPage).toHaveBeenCalledTimes(1);
    const [, , options] = vi.mocked(getAdminActionHistoryPage).mock.calls[0]!;
    expect(options).toEqual({ limit: 50, maxPages: 5, scanTimeoutMs: 8_000 });
  });

  it("returns a typed 503 when the bounded scan times out", async () => {
    const timeout = new DOMException("signal timed out", "TimeoutError");
    vi.mocked(getAdminActionHistoryPage).mockRejectedValueOnce(timeout);

    const result = await handleGetAdminHistory("meridian-usdc");

    expect(result.status).toBe(503);
    expect(result.body).toEqual({
      error: "Upstream request exceeded its deadline",
      code: "UPSTREAM_DEADLINE_EXCEEDED",
      retryAfterSeconds: 1,
    });
    expect(result.error).toBe(timeout);
  });
});

describe("handleGetAdminHistory cursor pagination", () => {
  it("forwards a cursor to the scan and returns the next one", async () => {
    vi.mocked(getAdminActionHistoryPage).mockResolvedValueOnce({
      actions: [],
      nextCursor: "next-page",
    });

    const result = await handleGetAdminHistory("meridian-usdc", "cursor-abc");

    const [, , options] = vi.mocked(getAdminActionHistoryPage).mock.calls[0]!;
    expect(options).toMatchObject({ cursor: "cursor-abc" });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ nextCursor: "next-page" });
  });

  it("returns a null nextCursor and sends no cursor on the first page", async () => {
    const result = await handleGetAdminHistory("meridian-usdc");

    const [, , options] = vi.mocked(getAdminActionHistoryPage).mock.calls[0]!;
    expect(options).not.toHaveProperty("cursor");
    expect(result.body).toMatchObject({ nextCursor: null });
  });

  it("returns 400 for a malformed cursor", async () => {
    vi.mocked(getAdminActionHistoryPage).mockRejectedValueOnce(
      new InvalidAdminHistoryCursorError()
    );

    const result = await handleGetAdminHistory("meridian-usdc", "!!!");

    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      error: "Invalid cursor",
      vaultId: "meridian-usdc",
    });
  });
});

describe("handleGetProtectedAdminHistory", () => {
  it("returns the auth error without reading history", async () => {
    vi.mocked(verifyAdmin).mockResolvedValueOnce({
      status: 401,
      body: { error: "Admin authentication required" },
    });

    const result = await handleGetProtectedAdminHistory(
      "meridian-usdc",
      undefined
    );

    expect(result.status).toBe(401);
    expect(getAdminActionHistoryPage).not.toHaveBeenCalled();
  });

  it("checks the session against the vault contract and returns the history page", async () => {
    const result = await handleGetProtectedAdminHistory(
      "meridian-usdc",
      "Bearer token",
      "cursor-1"
    );

    expect(verifyAdmin).toHaveBeenCalledWith(
      KNOWN_POOLS.mainnet["meridian-usdc"]!.contractId,
      "Bearer token"
    );
    expect(result.status).toBe(200);
    expect(getAdminActionHistoryPage).toHaveBeenCalledWith(
      expect.anything(),
      KNOWN_POOLS.mainnet["meridian-usdc"]!.contractId,
      expect.objectContaining({ cursor: "cursor-1" })
    );
  });

  it("returns 404 for an unknown vault before checking the session", async () => {
    const result = await handleGetProtectedAdminHistory(
      "unknown-vault",
      "Bearer token"
    );

    expect(result.status).toBe(404);
    expect(verifyAdmin).not.toHaveBeenCalled();
  });
});

describe("handleGetAdminHistory is public", () => {
  it("does not check an admin session", async () => {
    const result = await handleGetAdminHistory("meridian-usdc");

    expect(result.status).toBe(200);
    expect(verifyAdmin).not.toHaveBeenCalled();
  });

  it("resolves to the sole Meridian vault when vaultId is omitted, and returns 400 when multiple vaults exist", async () => {
    const single = await handleGetAdminHistory(undefined);
    expect(single.status).toBe(200);
    expect((single.body as { vaultId: string }).vaultId).toBe("meridian-usdc");

    const base = KNOWN_POOLS.mainnet["meridian-usdc"]!;
    KNOWN_POOLS.mainnet["meridian-eurc"] = {
      ...base,
      id: "meridian-eurc",
      asset: "EURC",
      contractId: "CEURCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    };
    try {
      const multi = await handleGetAdminHistory(undefined);
      expect(multi.status).toBe(400);
      const protectedMulti = await handleGetProtectedAdminHistory(
        undefined,
        "Bearer token"
      );
      expect(protectedMulti.status).toBe(400);
    } finally {
      delete KNOWN_POOLS.mainnet["meridian-eurc"];
    }
  });
});
