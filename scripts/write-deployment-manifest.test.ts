import { describe, expect, it } from "vitest";
import {
  deploymentStateMismatches,
  type DeploymentManifest,
  type LiveDeploymentSnapshot,
} from "../packages/shared/src/deployment-manifest";
import { runWriteDeploymentManifest } from "./write-deployment-manifest";

const address = (prefix: "C" | "G", fill: string) =>
  `${prefix}${fill.repeat(55)}`;

const vault = address("C", "A");
const blendAdapter = address("C", "B");
const defindexAdapter = address("C", "C");
const musdc = address("C", "D");
const usdc = address("C", "E");
const pool = address("C", "F");
const defindexVault = address("C", "G");
const admin = address("G", "A");
const hash = "a".repeat(64);
const txHash = "b".repeat(64);
const salt = "c".repeat(64);
const commit = "d".repeat(40);

const baseDeployment: DeploymentManifest["contracts"]["testnet"] = {
  vault: {
    address: vault,
    wasmHash: hash,
    salt: null,
    deploymentTransaction: null,
    sourceCommit: null,
    constructorArgs: {
      admin,
      usdc,
      musdc,
      adapter: blendAdapter,
      treasury: null,
    },
  },
  blendAdapter: {
    address: blendAdapter,
    wasmHash: hash,
    salt: null,
    deploymentTransaction: null,
    sourceCommit: null,
    constructorArgs: { vault, pool, usdc },
  },
  defindexAdapter: null,
  musdc: {
    address: musdc,
    wasmHash: hash,
    salt: null,
    deploymentTransaction: null,
    sourceCommit: null,
    constructorArgs: {
      admin: vault,
      decimals: 7,
      name: "Meridian USDC",
      symbol: "mUSDC",
    },
  },
  expectedState: {
    admin,
    treasury: null,
    usdc,
    musdc,
    activeAdapter: blendAdapter,
    paused: false,
  },
  adapterHistory: [],
};

const baseManifest: DeploymentManifest = {
  version: 2,
  note: "Deployment manifest",
  toolchain: {
    stellarCli: "28.0.0",
    rust: "1.100.0",
    sorobanSdk: "22.0.11",
    target: "wasm32v1-none",
  },
  contracts: {
    testnet: structuredClone(baseDeployment),
    mainnet: structuredClone(baseDeployment),
  },
};

const liveAfterDefindexCutover: LiveDeploymentSnapshot = {
  vault: {
    wasmHash: hash,
    storage: {
      ADMIN: admin,
      USDC: usdc,
      MUSDC: musdc,
      ADAPTER: defindexAdapter,
    },
  },
  blendAdapter: {
    wasmHash: hash,
    storage: { VAULT: vault, USDC: usdc, POOL: pool },
  },
  defindexAdapter: {
    wasmHash: hash,
    storage: { VAULT: vault, USDC: usdc, DFXVAULT: defindexVault },
  },
  musdc: { wasmHash: hash, storage: { ADMIN: vault } },
};

describe("runWriteDeploymentManifest", () => {
  it("records a DeFindex adapter without touching vault or mUSDC and activates it", () => {
    let stored = structuredClone(baseManifest);
    const deps = {
      readManifest: () => structuredClone(stored),
      writeManifest: (next: DeploymentManifest) => {
        stored = next;
      },
      getSourceCommit: () => commit,
      assertCleanContracts: () => undefined,
    };

    runWriteDeploymentManifest(
      [
        "--network",
        "testnet",
        "--record-adapter",
        "--defindex-address",
        defindexAdapter,
        "--defindex-hash",
        hash,
        "--defindex-salt",
        salt,
        "--defindex-tx",
        txHash,
        "--defindex-vault",
        defindexVault,
      ],
      deps
    );

    expect(stored.contracts.testnet.defindexAdapter?.address).toBe(
      defindexAdapter
    );
    expect(stored.contracts.testnet.vault).toEqual(baseDeployment.vault);
    expect(stored.contracts.testnet.musdc).toEqual(baseDeployment.musdc);

    runWriteDeploymentManifest(
      [
        "--network",
        "testnet",
        "--set-active-adapter",
        defindexAdapter,
        "--ledger",
        "424242",
        "--tx",
        txHash,
      ],
      deps
    );

    expect(stored.contracts.testnet.expectedState.activeAdapter).toBe(
      defindexAdapter
    );
    expect(stored.contracts.testnet.adapterHistory).toEqual([
      {
        from: blendAdapter,
        to: defindexAdapter,
        ledger: 424242,
        transaction: txHash,
      },
    ]);
    expect(
      deploymentStateMismatches(
        stored.contracts.testnet,
        liveAfterDefindexCutover
      )
    ).toEqual([]);
  });
});
