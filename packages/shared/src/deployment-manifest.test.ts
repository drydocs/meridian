import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  deploymentManifestSchema,
  deploymentStateMismatches,
  recordNetworkAdapter,
  replaceNetworkDeployment,
  setActiveAdapter,
  type DeploymentManifest,
  type LiveDeploymentSnapshot,
  type VaultDeployment,
} from "./deployment-manifest";
import { CONTRACT_ADDRESSES } from "./constants";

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

const eurcVault = address("C", "K");
const eurcBlendAdapter = address("C", "L");
const meurc = address("C", "M");
const eurc = address("C", "N");

const usdcVaultDeployment: VaultDeployment = {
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
    asset: usdc,
    musdc,
    activeAdapter: blendAdapter,
    paused: false,
  },
  adapterHistory: [],
} satisfies DeploymentManifest["contracts"]["testnet"];

const manifest = {
  version: 3,
  note: "Deployment manifest",
  toolchain: {
    stellarCli: "28.0.0",
    rust: "1.100.0",
    sorobanSdk: "22.0.11",
    target: "wasm32v1-none",
  },
  contracts: { testnet: networkDeployment, mainnet: networkDeployment },
} satisfies DeploymentManifest;

const live = {
  vault: {
    wasmHash: hash,
    storage: {
      ADMIN: admin,
      USDC: usdc,
      MUSDC: musdc,
      ADAPTER: blendAdapter,
    },
  },
  blendAdapter: {
    wasmHash: hash,
    storage: { VAULT: vault, USDC: usdc, POOL: pool },
  },
  defindexAdapter: null,
  musdc: { wasmHash: hash, storage: { ADMIN: vault } },
} satisfies LiveDeploymentSnapshot;

const defindexAdapterObj: DefindexAdapterDeployment = {
  address: defindexAdapter,
  wasmHash: hash,
  salt: null,
  deploymentTransaction: null,
  sourceCommit: null,
  constructorArgs: { vault, defindexVault, usdc },
};

const deploymentWithDefindex =
  (): DeploymentManifest["contracts"]["testnet"] => ({
    vaults: {
      USDC: {
        ...structuredClone(usdcVaultDeployment),
        vault: {
          ...structuredClone(usdcVaultDeployment.vault),
          constructorArgs: {
            ...usdcVaultDeployment.vault.constructorArgs,
            adapter: defindexAdapter,
          },
        },
        expectedState: {
          ...usdcVaultDeployment.expectedState,
          activeAdapter: defindexAdapter,
        },
      },
    },
    defindexAdapter: structuredClone(defindexAdapterObj),
  });

const liveWithDefindex = (): LiveDeploymentSnapshot => ({
  ...structuredClone(live),
  vault: {
    ...structuredClone(live.vault),
    storage: { ...live.vault.storage, ADAPTER: defindexAdapter },
  },
  defindexAdapter: {
    wasmHash: hash,
    storage: { VAULT: vault, USDC: usdc, DFXVAULT: defindexVault },
  },
});

describe("deploymentManifestSchema", () => {
  it("accepts explicit nulls for unavailable legacy metadata", () => {
    expect(deploymentManifestSchema.parse(manifest)).toEqual(manifest);
  });

  it("rejects fields that could accidentally persist secrets", () => {
    const withSecret = structuredClone(manifest) as Record<string, unknown>;
    const contracts = withSecret.contracts as Record<string, unknown>;
    const testnet = contracts.testnet as Record<string, unknown>;
    const vaults = testnet.vaults as Record<string, unknown>;
    const testnetUsdc = vaults.USDC as Record<string, unknown>;
    const testnetVault = testnetUsdc.vault as Record<string, unknown>;
    testnetVault.secretKey = "S...";

    expect(() => deploymentManifestSchema.parse(withSecret)).toThrow();
  });

  it("rejects contract bindings outside the recorded stack", () => {
    const inconsistent = structuredClone(manifest);
    inconsistent.contracts.testnet.vaults.USDC.blendAdapter.constructorArgs.vault =
      address("C", "G");

    expect(() => deploymentManifestSchema.parse(inconsistent)).toThrow(
      "Deployment relationship does not match the recorded stack"
    );
  });

  it("accepts a DeFindex adapter wired into the recorded stack", () => {
    const withDefindex = {
      ...structuredClone(manifest),
      contracts: {
        ...structuredClone(manifest.contracts),
        testnet: deploymentWithDefindex(),
      },
    } satisfies DeploymentManifest;

    expect(deploymentManifestSchema.parse(withDefindex)).toEqual(withDefindex);
  });

  it("rejects an active adapter that is not recorded in the deployment", () => {
    const inconsistent = structuredClone(manifest);
    const unknownAdapter = address("C", "H");
    inconsistent.contracts.testnet.vaults.USDC.vault.constructorArgs.adapter =
      unknownAdapter;
    inconsistent.contracts.testnet.vaults.USDC.expectedState.activeAdapter =
      unknownAdapter;

    expect(() => deploymentManifestSchema.parse(inconsistent)).toThrow(
      "Active adapter is not recorded in this deployment"
    );
  });

  it.each([
    ["admin", address("G", "B")],
    ["adapter", address("C", "G")],
  ] as const)(
    "rejects a vault constructor %s that differs from expected live state",
    (field, value) => {
      const inconsistent = structuredClone(manifest);
      inconsistent.contracts.testnet.vaults.USDC.vault.constructorArgs[field] =
        value;

      expect(() => deploymentManifestSchema.parse(inconsistent)).toThrow(
        "Deployment relationship does not match the recorded stack"
      );
    }
  );
});

describe("parseDeploymentManifest (v2 -> v3 migration)", () => {
  it("loads a version 2 manifest and migrates it in memory to version 3", () => {
    const v2Network = {
      vault: usdcVaultDeployment.vault,
      blendAdapter: usdcVaultDeployment.blendAdapter,
      defindexAdapter: null,
      musdc: usdcVaultDeployment.musdc,
      expectedState: {
        admin,
        treasury: null,
        usdc,
        musdc,
        activeAdapter: blendAdapter,
        paused: false,
      },
    };
    const v2Manifest = {
      version: 2,
      note: "Deployment manifest",
      toolchain: manifest.toolchain,
      contracts: {
        testnet: v2Network,
        mainnet: v2Network,
      },
    };

    const migrated = parseDeploymentManifest(v2Manifest);
    expect(migrated).toEqual(manifest);
  });
});

describe("deploymentStateMismatches", () => {
  it("accepts matching live wiring and treats an absent PAUSED key as false", () => {
    expect(deploymentStateMismatches(usdcVaultDeployment, live)).toEqual([]);
  });

  it("reports bytecode and relationship drift", () => {
    const drifted = structuredClone(live);
    drifted.vault.storage.ADAPTER = address("C", "G");
    drifted.blendAdapter.storage.USDC = address("C", "H");
    drifted.musdc.wasmHash = "b".repeat(64);

    expect(deploymentStateMismatches(usdcVaultDeployment, drifted)).toEqual([
      `vault.activeAdapter: expected ${blendAdapter}, found ${address("C", "G")}`,
      `blendAdapter.asset: expected ${usdc}, found ${address("C", "H")}`,
      `musdc.wasmHash: expected ${hash}, found ${"b".repeat(64)}`,
    ]);
  });

  it("reports an unexpected live DeFindex deployment", () => {
    expect(
      deploymentStateMismatches(usdcVaultDeployment, liveWithDefindex(), null)
    ).toContain("defindexAdapter: expected no deployment, found one");
  });

  it("reports a missing live DeFindex deployment", () => {
    const withDefindex = deploymentWithDefindex();
    expect(
      deploymentStateMismatches(
        withDefindex.vaults.USDC,
        live,
        withDefindex.defindexAdapter
      )
    ).toContain("defindexAdapter: expected a deployment, found none");
  });

  it("accepts matching live DeFindex state", () => {
    const withDefindex = deploymentWithDefindex();
    expect(
      deploymentStateMismatches(
        withDefindex.vaults.USDC,
        liveWithDefindex(),
        withDefindex.defindexAdapter
      )
    ).toEqual([]);
  });
});

describe("replaceNetworkDeployment and replaceVaultDeployment", () => {
  it("replaces only the requested network and validates the result", () => {
    const replacement = deploymentWithDefindex();

    expect(replaceNetworkDeployment(manifest, "testnet", replacement)).toEqual({
      ...manifest,
      contracts: { testnet: replacement, mainnet: networkDeployment },
    });
  });

  it("adds a EURC vault deployment without touching USDC", () => {
    const updated = replaceVaultDeployment(
      manifest,
      "testnet",
      "EURC",
      eurcVaultDeployment
    );

    expect(updated.contracts.testnet.vaults.USDC).toEqual(usdcVaultDeployment);
    expect(updated.contracts.testnet.vaults.EURC).toEqual(eurcVaultDeployment);
    expect(updated.contracts.mainnet.vaults.EURC).toBeUndefined();
  });
});

describe("manifestVsConstantsMismatches", () => {
  const checkedInManifest = parseDeploymentManifest(
    JSON.parse(
      readFileSync(
        join(__dirname, "..", "deployed-contracts.json"),
        "utf8"
      )
    )
  );

  it("passes when VAULT_REGISTRY and manifest agree", () => {
    expect(manifestVsConstantsMismatches(checkedInManifest)).toEqual([]);
  });

  it("fails when VAULT_REGISTRY has a vault missing from the manifest", () => {
    const registryWithExtraEurc = {
      testnet: {
        USDC: {
          vault: checkedInManifest.contracts.testnet.vaults.USDC.vault.address,
          shareToken:
            checkedInManifest.contracts.testnet.vaults.USDC.musdc.address,
        },
        EURC: {
          vault: eurcVault,
          shareToken: meurc,
        },
      },
      mainnet: {
        USDC: {
          vault: checkedInManifest.contracts.mainnet.vaults.USDC.vault.address,
          shareToken:
            checkedInManifest.contracts.mainnet.vaults.USDC.musdc.address,
        },
      },
    };

    const mismatches = manifestVsConstantsMismatches(
      checkedInManifest,
      registryWithExtraEurc,
      CONTRACT_ADDRESSES
    );
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]).toContain("testnet EURC");
    expect(mismatches[0]).toContain("manifest has no deployment");
  });

  it("fails when the manifest has a vault missing from VAULT_REGISTRY", () => {
    const manifestWithExtraEurc = replaceVaultDeployment(
      checkedInManifest,
      "testnet",
      "EURC",
      eurcVaultDeployment
    );

    const mismatches = manifestVsConstantsMismatches(manifestWithExtraEurc);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]).toContain("testnet EURC");
    expect(mismatches[0]).toContain("VAULT_REGISTRY.testnet.EURC is missing");
  });
});

describe("write-deployment-manifest.ts", () => {
  it("writes a EURC deployment without touching USDC", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "meridian-manifest-test-"));
    const tempManifestPath = join(tempDir, "deployed-contracts.json");
    try {
      writeFileSync(tempManifestPath, JSON.stringify(manifest, null, 2) + "\n");
      const repoRoot = join(__dirname, "..", "..", "..");
      const tsxBin = join(
        repoRoot,
        "node_modules",
        ".bin",
        process.platform === "win32" ? "tsx.cmd" : "tsx"
      );
      execFileSync(
        tsxBin,
        [
          join(repoRoot, "scripts", "write-deployment-manifest.ts"),
          "--manifest",
          tempManifestPath,
          "--network",
          "testnet",
          "--asset",
          "EURC",
          "--vault-address",
          eurcVault,
          "--vault-hash",
          hash,
          "--vault-salt",
          hash,
          "--vault-tx",
          hash,
          "--blend-address",
          eurcBlendAdapter,
          "--blend-hash",
          hash,
          "--blend-salt",
          hash,
          "--blend-tx",
          hash,
          "--musdc-address",
          meurc,
          "--musdc-hash",
          hash,
          "--musdc-salt",
          hash,
          "--musdc-tx",
          hash,
          "--admin",
          admin,
          "--treasury",
          admin,
          "--asset-id",
          eurc,
          "--blend-pool",
          pool,
        ],
        {
          cwd: repoRoot,
          shell: process.platform === "win32",
        }
      );

      const written = parseDeploymentManifest(
        JSON.parse(readFileSync(tempManifestPath, "utf8"))
      );
      expect(written.version).toBe(3);
      expect(written.contracts.testnet.vaults.USDC).toEqual(
        manifest.contracts.testnet.vaults.USDC
      );
      expect(written.contracts.testnet.vaults.EURC?.vault.address).toBe(
        eurcVault
      );
      expect(
        written.contracts.testnet.vaults.EURC?.musdc.constructorArgs.name
      ).toBe("Meridian EURC");
      expect(
        written.contracts.testnet.vaults.EURC?.musdc.constructorArgs.symbol
      ).toBe("mEURC");
      expect(
        written.contracts.testnet.vaults.EURC?.expectedState.asset
      ).toBe(eurc);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("adapterHistory and adapter lifecycle helpers", () => {
  const txHash = "b".repeat(64);
  const salt = "c".repeat(64);
  const commit = "d".repeat(40);

  it("defaults omitted adapterHistory to an empty array", () => {
    const legacy = structuredClone(manifest) as Record<string, unknown>;
    const contracts = legacy.contracts as Record<
      string,
      Record<string, unknown>
    >;
    delete contracts.testnet!.adapterHistory;
    delete contracts.mainnet!.adapterHistory;

    const parsed = deploymentManifestSchema.parse(legacy);
    expect(parsed.contracts.testnet.adapterHistory).toEqual([]);
    expect(parsed.contracts.mainnet.adapterHistory).toEqual([]);
  });

  it("records a DeFindex adapter and activates it with adapterHistory", () => {
    const withDefindex = recordNetworkAdapter(manifest, "testnet", {
      kind: "defindex",
      record: {
        address: defindexAdapter,
        wasmHash: hash,
        salt,
        deploymentTransaction: txHash,
        sourceCommit: commit,
        constructorArgs: { vault, defindexVault, usdc },
      },
    });

    expect(withDefindex.contracts.testnet.vault).toEqual(deployment.vault);
    expect(withDefindex.contracts.testnet.musdc).toEqual(deployment.musdc);
    expect(withDefindex.contracts.testnet.expectedState.activeAdapter).toBe(
      blendAdapter
    );

    const activated = setActiveAdapter(withDefindex, "testnet", {
      activeAdapter: defindexAdapter,
      ledger: 123456,
      transaction: txHash,
    });

    expect(activated.contracts.testnet.expectedState.activeAdapter).toBe(
      defindexAdapter
    );
    expect(activated.contracts.testnet.vault.constructorArgs.adapter).toBe(
      blendAdapter
    );
    expect(activated.contracts.testnet.adapterHistory).toEqual([
      {
        from: blendAdapter,
        to: defindexAdapter,
        ledger: 123456,
        transaction: txHash,
      },
    ]);
    expect(
      deploymentStateMismatches(activated.contracts.testnet, liveWithDefindex())
    ).toEqual([]);
  });

  it("rejects non-continuous adapterHistory chains", () => {
    const invalid: DeploymentManifest = structuredClone(manifest);
    invalid.contracts.testnet.defindexAdapter = {
      address: defindexAdapter,
      wasmHash: hash,
      salt: null,
      deploymentTransaction: null,
      sourceCommit: null,
      constructorArgs: { vault, defindexVault, usdc },
    };
    invalid.contracts.testnet.expectedState.activeAdapter = defindexAdapter;
    invalid.contracts.testnet.adapterHistory = [
      {
        from: blendAdapter,
        to: address("C", "H"),
        ledger: 100,
        transaction: txHash,
      },
      {
        from: blendAdapter,
        to: defindexAdapter,
        ledger: 200,
        transaction: txHash,
      },
    ];

    expect(() => deploymentManifestSchema.parse(invalid)).toThrow(
      "Adapter history entries must form a continuous chain"
    );
  });
});
