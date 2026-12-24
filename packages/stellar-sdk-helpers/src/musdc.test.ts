import { describe, it, expect, vi, beforeEach } from "vitest";
import { Horizon, nativeToScVal, rpc } from "@stellar/stellar-sdk";
import {
  getBalance,
  getAllowance,
  hasTrustline,
  InvalidAddressError,
  MusdcHorizonError,
  MusdcReadError,
  MusdcRpcError,
  MusdcUnsupportedNetworkError,
} from "./musdc";
import type { StellarNetwork } from "./types";

const TESTNET: StellarNetwork = {
  network: "testnet",
  rpcUrl: "https://soroban-testnet.stellar.org",
  passphrase: "Test SDF Network ; September 2015",
};

const MAINNET: StellarNetwork = {
  network: "mainnet",
  rpcUrl: "https://mainnet.sorobanrpc.com",
  passphrase: "Public Global Stellar Network ; September 2015",
};

const FUTURENET: StellarNetwork = {
  network: "futurenet",
  rpcUrl: "https://rpc-futurenet.stellar.org",
  passphrase: "Test SDF Future Network ; October 2022",
};

const VALID_ACCOUNT =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const VALID_SPENDER =
  "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const VALID_CONTRACT =
  "CAIQBVLBIUWQGE6DQUHDMZ2QWI7QP6KTCN7GP2BIZ6JZC4ES47JO4SSM";
const CLASSIC_ISSUER =
  "GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56";

function mockRpcServer(
  impl: () => Promise<rpc.Api.SimulateTransactionResponse>
): { server: rpc.Server; simulateTransaction: ReturnType<typeof vi.fn> } {
  const simulateTransaction = vi.fn(impl);
  return {
    server: { simulateTransaction } as unknown as rpc.Server,
    simulateTransaction,
  };
}

function simSuccess(
  amount: bigint
): rpc.Api.SimulateTransactionSuccessResponse {
  return {
    id: "sim-1",
    latestLedger: 100,
    events: [],
    result: {
      auth: [],
      retval: nativeToScVal(amount, { type: "i128" }),
    },
    transactionData: {} as never,
    minResourceFee: "100",
    _parsed: true,
  };
}

function simError(error: string): rpc.Api.SimulateTransactionErrorResponse {
  return {
    id: "sim-err",
    latestLedger: 100,
    error,
    events: [],
    _parsed: true,
  };
}

describe("mUSDC SDK read helpers", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("getBalance", () => {
    it("returns 0n for an account with a zero balance", async () => {
      const { server, simulateTransaction } = mockRpcServer(async () =>
        simSuccess(0n)
      );

      const balance = await getBalance(TESTNET, VALID_ACCOUNT, { server });

      expect(balance).toBe(0n);
      expect(simulateTransaction).toHaveBeenCalledTimes(1);
    });

    it("returns the funded balance in stroops for testnet and mainnet", async () => {
      const funded = 125_500_000n; // 12.55 mUSDC
      const { server } = mockRpcServer(async () => simSuccess(funded));

      expect(await getBalance(TESTNET, VALID_ACCOUNT, { server })).toBe(funded);
      expect(await getBalance(MAINNET, VALID_ACCOUNT, { server })).toBe(funded);
    });

    it("accepts a contract (C...) address", async () => {
      const { server } = mockRpcServer(async () => simSuccess(42_000_000n));

      const balance = await getBalance(TESTNET, VALID_CONTRACT, { server });
      expect(balance).toBe(42_000_000n);
    });

    it("validates the address before making any RPC call", async () => {
      const { server, simulateTransaction } = mockRpcServer(async () =>
        simSuccess(10n)
      );

      await expect(
        getBalance(TESTNET, "NOT_A_STELLAR_ADDRESS", { server })
      ).rejects.toThrow(InvalidAddressError);
      expect(simulateTransaction).not.toHaveBeenCalled();
    });

    it("throws MusdcUnsupportedNetworkError when no contract is configured", async () => {
      const { server, simulateTransaction } = mockRpcServer(async () =>
        simSuccess(0n)
      );

      await expect(
        getBalance(FUTURENET, VALID_ACCOUNT, { server })
      ).rejects.toThrow(MusdcUnsupportedNetworkError);
      expect(simulateTransaction).not.toHaveBeenCalled();
    });

    it("throws MusdcRpcError when the RPC simulation fails", async () => {
      const { server } = mockRpcServer(async () =>
        simError("HostError: contract unreachable")
      );

      const err = await getBalance(TESTNET, VALID_ACCOUNT, { server }).catch(
        (e: unknown) => e
      );
      expect(err).toBeInstanceOf(MusdcRpcError);
      expect(err).toBeInstanceOf(MusdcReadError);
      expect((err as MusdcRpcError).code).toBe("RPC_ERROR");
    });

    it("throws MusdcRpcError when the RPC transport rejects", async () => {
      const { server } = mockRpcServer(async () => {
        throw new Error("ECONNREFUSED");
      });

      await expect(
        getBalance(TESTNET, VALID_ACCOUNT, { server })
      ).rejects.toThrow(MusdcRpcError);
    });
  });

  describe("getAllowance", () => {
    it("returns 0n when no allowance is granted", async () => {
      const { server } = mockRpcServer(async () => simSuccess(0n));

      const allowance = await getAllowance(
        TESTNET,
        VALID_ACCOUNT,
        VALID_SPENDER,
        { server }
      );
      expect(allowance).toBe(0n);
    });

    it("returns the allowance in stroops when granted", async () => {
      const { server } = mockRpcServer(async () => simSuccess(50_000_000n));

      const allowance = await getAllowance(
        MAINNET,
        VALID_ACCOUNT,
        VALID_CONTRACT,
        { server }
      );
      expect(allowance).toBe(50_000_000n);
    });

    it("validates owner and spender before making any RPC call", async () => {
      const { server, simulateTransaction } = mockRpcServer(async () =>
        simSuccess(10n)
      );

      await expect(
        getAllowance(TESTNET, "bad-owner", VALID_SPENDER, { server })
      ).rejects.toThrow(InvalidAddressError);
      await expect(
        getAllowance(TESTNET, VALID_ACCOUNT, "bad-spender", { server })
      ).rejects.toThrow(InvalidAddressError);
      expect(simulateTransaction).not.toHaveBeenCalled();
    });

    it("throws MusdcRpcError on RPC failure", async () => {
      const { server } = mockRpcServer(async () => {
        throw new Error("RPC 503");
      });

      await expect(
        getAllowance(TESTNET, VALID_ACCOUNT, VALID_SPENDER, { server })
      ).rejects.toThrow(MusdcRpcError);
    });
  });

  describe("hasTrustline", () => {
    it("returns true for SEP-41 networks with no classic issuer without calling Horizon", async () => {
      const loadAccount = vi.fn();
      const horizonServer = { loadAccount } as unknown as Horizon.Server;

      const result = await hasTrustline(TESTNET, VALID_ACCOUNT, {
        horizonServer,
      });

      expect(result).toBe(true);
      expect(loadAccount).not.toHaveBeenCalled();
    });

    it("returns true when the account has the classic MUSDC trustline", async () => {
      const loadAccount = vi.fn(async () => ({
        balances: [
          {
            asset_type: "credit_alphanum12",
            asset_code: "MUSDC",
            asset_issuer: CLASSIC_ISSUER,
            balance: "0.0000000",
          },
        ],
      }));
      const horizonServer = { loadAccount } as unknown as Horizon.Server;

      const result = await hasTrustline(TESTNET, VALID_ACCOUNT, {
        horizonServer,
        issuer: CLASSIC_ISSUER,
      });

      expect(result).toBe(true);
      expect(loadAccount).toHaveBeenCalledWith(VALID_ACCOUNT);
    });

    it("returns false when the account is missing the classic MUSDC trustline", async () => {
      const loadAccount = vi.fn(async () => ({
        balances: [
          {
            asset_type: "native",
            balance: "100.0000000",
          },
        ],
      }));
      const horizonServer = { loadAccount } as unknown as Horizon.Server;

      const result = await hasTrustline(TESTNET, VALID_ACCOUNT, {
        horizonServer,
        issuer: CLASSIC_ISSUER,
      });

      expect(result).toBe(false);
    });

    it("returns false when Horizon returns 404 for an unfunded account", async () => {
      const loadAccount = vi.fn(async () => {
        const err = new Error("Not Found") as Error & {
          response?: { status: number };
        };
        err.response = { status: 404 };
        throw err;
      });
      const horizonServer = { loadAccount } as unknown as Horizon.Server;

      const result = await hasTrustline(TESTNET, VALID_ACCOUNT, {
        horizonServer,
        issuer: CLASSIC_ISSUER,
      });

      expect(result).toBe(false);
    });

    it("throws MusdcHorizonError on non-404 Horizon failures", async () => {
      const loadAccount = vi.fn(async () => {
        throw new Error("Horizon 502 Bad Gateway");
      });
      const horizonServer = { loadAccount } as unknown as Horizon.Server;

      await expect(
        hasTrustline(TESTNET, VALID_ACCOUNT, {
          horizonServer,
          issuer: CLASSIC_ISSUER,
        })
      ).rejects.toThrow(MusdcHorizonError);
    });

    it("validates the account address before calling Horizon", async () => {
      const loadAccount = vi.fn();
      const horizonServer = { loadAccount } as unknown as Horizon.Server;

      await expect(
        hasTrustline(TESTNET, "INVALID", {
          horizonServer,
          issuer: CLASSIC_ISSUER,
        })
      ).rejects.toThrow(InvalidAddressError);
      await expect(
        hasTrustline(TESTNET, VALID_CONTRACT, {
          horizonServer,
          issuer: CLASSIC_ISSUER,
        })
      ).rejects.toThrow(InvalidAddressError);
      expect(loadAccount).not.toHaveBeenCalled();
    });
  });
});
