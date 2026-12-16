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
  vi.mocked(simulateView).mockResolvedValue(BALANCE);
  vi.mocked(simulateContractCall).mockResolvedValue({
    value: 50_000_000n,
    events: [],
  });
  vi.mocked(sharesBurnedFromSimulation).mockReturnValue(48_000_000n);
});

describe("quoteVaultAction withdraw_assets", () => {
  it("returns the shares the vault will burn and a padded share cap", async () => {
    await expect(quote()).resolves.toEqual({
      action: "withdraw_assets",
      expectedShares: "4.8",
      expectedAssets: "5",
      fee: "0",
      recommendedMinimum: "4.9999999",
      recommendedMaximum: "4.824",
      slippageBps: 50,
      ledger: 777,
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
    vi.mocked(simulateView).mockResolvedValue(48_200_000n);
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
