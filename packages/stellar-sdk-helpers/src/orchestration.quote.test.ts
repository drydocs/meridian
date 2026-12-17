import { describe, it, expect, vi, beforeEach } from "vitest";
import { Address, nativeToScVal } from "@stellar/stellar-sdk";
import type { StellarNetwork } from "./types";

vi.mock("./known-pools", () => ({
  KNOWN_POOLS: {
    testnet: {
      "meridian-usdc": {
        id: "meridian-usdc",
        protocol: "meridian",
        contractId: "CBK5RI4BCA7TLSD2S5Q5TH2LUQAT55GF34OBTWPFUKWZ5O6YXSQDAWOJ",
        assetId: "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU",
        asset: "USDC",
      },
    },
    mainnet: {},
  },
}));

vi.mock("./internal", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./internal")>()),
  getRpcServer: vi.fn(() => ({
    getLatestLedger: vi.fn(async () => ({ sequence: 777 })),
  })),
}));

vi.mock("./tx", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./tx")>()),
  simulateView: vi.fn(),
  simulateContractCall: vi.fn(),
}));

vi.mock("./vault-events", () => ({
  sharesBurnedFromSimulation: vi.fn(),
}));

import { quoteVaultAction } from "./orchestration";
import {
  ContractSimulationError,
  simulateContractCall,
  simulateView,
} from "./tx";
import { sharesBurnedFromSimulation } from "./vault-events";

const VAULT_CONTRACT =
  "CBK5RI4BCA7TLSD2S5Q5TH2LUQAT55GF34OBTWPFUKWZ5O6YXSQDAWOJ";
const WALLET = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const network: StellarNetwork = {
  network: "testnet",
  rpcUrl: "https://soroban-testnet.stellar.org",
  passphrase: "Test SDF Network ; September 2015",
};

// 10 mUSDC held; 5 USDC out burns 4.8 shares.
const BALANCE = 100_000_000n;

function quote(
  overrides: { assets?: string | undefined; slippageBps?: number } = {}
) {
  return quoteVaultAction({
    vaultId: "meridian-usdc",
    walletAddress: WALLET,
    action: "withdraw_assets",
    assets: "5",
    network,
    slippageBps: 50,
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(simulateView).mockImplementation(
    async (_server, _contractId, _passphrase, method) => {
      if (method === "is_paused") return false;
      if (method === "preview_deposit") return 95_000_000n;
      if (method === "get_total_deposit_cap") return 0n;
      if (method === "get_total_assets") return 100_000_000n;
      if (method === "get_position") return BALANCE;
      if (method === "preview_withdraw") {
        return {
          gross_assets: 51_000_000n,
          fee: 1_000_000n,
          treasury_shares: 500_000n,
          assets_out: 50_000_000n,
          available_liquidity: 80_000_000n,
        };
      }
      throw new Error(`Unexpected quote view ${method}`);
    }
  );
  vi.mocked(simulateContractCall).mockResolvedValue({
    value: 50_000_000n,
    events: [],
  });
  vi.mocked(sharesBurnedFromSimulation).mockReturnValue(48_000_000n);
});

describe("quoteVaultAction withdraw_assets", () => {
  it("rejects slippage above the server's 500 bps ceiling", async () => {
    await expect(quote({ slippageBps: 501 })).rejects.toThrow(
      "slippageBps must be between 0 and 500"
    );
    expect(simulateView).not.toHaveBeenCalled();
  });

  it("returns the shares the vault will burn and a padded share cap", async () => {
    await expect(quote()).resolves.toEqual({
      action: "withdraw_assets",
      expectedShares: "4.8",
      expectedAssets: "5",
      grossAssets: "5.1",
      performanceFee: "0.1",
      treasuryShares: "0.05",
      availableLiquidity: "8",
      depositCapHeadroom: null,
      maxWithdrawable: "5.1",
      isLiquidityExceeded: false,
      networkFee: null,
      recommendedMinimum: "4.9999999",
      recommendedMaximum: "4.824",
      slippageBps: 50,
      ledger: 777,
    });
  });

  it("returns a blocked quote before simulating an over-liquidity exact withdrawal", async () => {
    vi.mocked(simulateView).mockImplementation(
      async (_server, _contractId, _passphrase, method) => {
        if (method === "get_position") return BALANCE;
        if (method === "preview_withdraw") {
          return {
            gross_assets: 51_000_000n,
            fee: 1_000_000n,
            treasury_shares: 500_000n,
            assets_out: 50_000_000n,
            available_liquidity: 4_000_000n,
          };
        }
        throw new Error(`Unexpected quote view ${method}`);
      }
    );

    await expect(quote()).resolves.toMatchObject({
      action: "withdraw_assets",
      grossAssets: null,
      performanceFee: null,
      availableLiquidity: "4",
      maxWithdrawable: "4",
      isLiquidityExceeded: true,
    });
    expect(simulateContractCall).not.toHaveBeenCalled();
  });

  describe("quoteVaultAction deposit and withdraw", () => {
    it("returns remaining deposit cap headroom from on-chain totals", async () => {
      vi.mocked(simulateView).mockImplementation(
        async (_server, _contractId, _passphrase, method) => {
          if (method === "is_paused") return false;
          if (method === "preview_deposit") return 9_500_000n;
          if (method === "get_total_deposit_cap") return 200_000_000n;
          if (method === "get_total_assets") return 125_000_000n;
          throw new Error(`Unexpected quote view ${method}`);
        }
      );

      await expect(
        quoteVaultAction({
          vaultId: "meridian-usdc",
          walletAddress: WALLET,
          action: "deposit",
          amount: "10",
          network,
          slippageBps: 50,
        })
      ).resolves.toMatchObject({
        grossAssets: "10",
        performanceFee: "0",
        treasuryShares: "0",
        depositCapHeadroom: "75",
        availableLiquidity: null,
        recommendedMinimum: "9.4525",
        networkFee: null,
      });
    });

    it("exposes the contract's withdrawal fee, treasury shares, and liquidity", async () => {
      await expect(
        quoteVaultAction({
          vaultId: "meridian-usdc",
          walletAddress: WALLET,
          action: "withdraw",
          shares: "5",
          network,
          slippageBps: 50,
        })
      ).resolves.toMatchObject({
        grossAssets: "5.1",
        expectedAssets: "5",
        performanceFee: "0.1",
        treasuryShares: "0.05",
        availableLiquidity: "8",
        maxWithdrawable: "5.1",
        isLiquidityExceeded: false,
        recommendedMinimum: "4.975",
      });
    });
  });

  it("simulates withdraw_assets with the holder's whole balance as the cap", async () => {
    await quote();

    expect(simulateContractCall).toHaveBeenCalledWith(
      expect.anything(),
      VAULT_CONTRACT,
      network.passphrase,
      "withdraw_assets",
      Address.fromString(WALLET).toScVal(),
      nativeToScVal(50_000_000n, { type: "i128" }),
      nativeToScVal(BALANCE, { type: "i128" })
    );
    expect(sharesBurnedFromSimulation).toHaveBeenCalledWith(
      [],
      VAULT_CONTRACT,
      WALLET
    );
  });

  it("caps the share cap at the holder's balance", async () => {
    vi.mocked(simulateView).mockImplementation(
      async (_server, _contractId, _passphrase, method) =>
        method === "get_position"
          ? 48_200_000n
          : {
              gross_assets: 51_000_000n,
              fee: 1_000_000n,
              treasury_shares: 500_000n,
              assets_out: 50_000_000n,
              available_liquidity: 80_000_000n,
            }
    );
    const result = await quote();
    expect(result.recommendedMaximum).toBe("4.82");
  });

  it("rounds the share cap up to the next stroop", async () => {
    vi.mocked(sharesBurnedFromSimulation).mockReturnValue(1n);
    const result = await quote();
    expect(result.recommendedMaximum).toBe("0.0000002");
  });

  it("applies the requested slippage to the share cap", async () => {
    const result = await quote({ slippageBps: 0 });
    expect(result.recommendedMaximum).toBe("4.8");
  });

  it("fails when the simulation reports no burned shares", async () => {
    vi.mocked(sharesBurnedFromSimulation).mockReturnValue(undefined);
    await expect(quote()).rejects.toThrow(/did not report the shares/);
  });

  it("propagates a contract rejection such as MaxSharesExceeded", async () => {
    const err = new ContractSimulationError(31, "Error(Contract, #31)");
    vi.mocked(simulateContractCall).mockRejectedValue(err);
    await expect(quote({ assets: "1000000" })).rejects.toBe(err);
  });

  it("requires assets", async () => {
    await expect(quote({ assets: undefined })).rejects.toThrow(
      /assets is required/
    );
    expect(simulateContractCall).not.toHaveBeenCalled();
  });
});
