#!/usr/bin/env tsx
import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  DEPLOYMENT_SCRIPT_NETWORKS,
  deploymentManifestSchema,
  recordNetworkAdapter,
  replaceNetworkDeployment,
  setActiveAdapter,
  type DeploymentManifest,
  type DeploymentNetwork,
  type VaultDeployment,
} from "../packages/shared/src/deployment-manifest";

const REPO_ROOT = join(__dirname, "..");
const DEFAULT_MANIFEST_PATH = join(
  REPO_ROOT,
  "packages",
  "shared",
  "deployed-contracts.json"
);

export interface WriteManifestDeps {
  readManifest: () => DeploymentManifest;
  writeManifest: (manifest: DeploymentManifest) => void;
  writeLocalnetDeployment?: (deployment: NetworkDeployment) => void;
  getSourceCommit: () => string;
  assertCleanContracts: () => void;
}

function parseCliArgs(argv: string[]) {
  return parseArgs({
    args: argv.filter((arg, index) => index !== 0 || arg !== "--"),
    options: {
      network: { type: "string" },
      "record-adapter": { type: "boolean", default: false },
      "set-active-adapter": { type: "string" },
      ledger: { type: "string" },
      tx: { type: "string" },
      "vault-address": { type: "string" },
      "vault-hash": { type: "string" },
      "vault-salt": { type: "string" },
      "vault-tx": { type: "string" },
      "blend-address": { type: "string" },
      "blend-hash": { type: "string" },
      "blend-salt": { type: "string" },
      "blend-tx": { type: "string" },
      "defindex-address": { type: "string" },
      "defindex-hash": { type: "string" },
      "defindex-salt": { type: "string" },
      "defindex-tx": { type: "string" },
      "defindex-vault": { type: "string" },
      "musdc-address": { type: "string" },
      "musdc-hash": { type: "string" },
      "musdc-salt": { type: "string" },
      "musdc-tx": { type: "string" },
      admin: { type: "string" },
      treasury: { type: "string" },
      usdc: { type: "string" },
      "blend-pool": { type: "string" },
    },
    strict: true,
  });
}

function git(args: string[]): string {
  return execFileSync("git", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
  }).trim();
}

function defaultDeps(manifestPath = MANIFEST_PATH): WriteManifestDeps {
  return {
    readManifest: () =>
      deploymentManifestSchema.parse(
        JSON.parse(readFileSync(manifestPath, "utf8"))
      ),
    writeManifest: (updated) => {
      const temporaryPath = manifestPath + "." + process.pid + ".tmp";
      writeFileSync(temporaryPath, JSON.stringify(updated, null, 2) + "\n", {
        mode: 0o644,
      });
      renameSync(temporaryPath, manifestPath);
    },
    // localnet writes only to $MANIFEST_OUT (defaults to a separate file) and
    // never touches the checked-in deployed-contracts.json, so the deploy
    // rehearsal CI can verify the manifest pipeline without dirtying the tree.
    writeLocalnetDeployment: (deployment) => {
      const outputPath =
        process.env.MANIFEST_OUT ??
        join(
          REPO_ROOT,
          "packages",
          "shared",
          "deployed-contracts.localnet.json"
        );
      const temporaryPath = outputPath + "." + process.pid + ".tmp";
      writeFileSync(
        temporaryPath,
        JSON.stringify({ network: "localnet", deployment }, null, 2) + "\n",
        { mode: 0o644 }
      );
      renameSync(temporaryPath, outputPath);
      console.log("Wrote localnet deployment manifest: " + outputPath);
    },
    getSourceCommit: () => git(["rev-parse", "HEAD"]),
    assertCleanContracts: () => {
      const dirtyContracts = git([
        "status",
        "--porcelain",
        "--untracked-files=all",
        "--",
        "packages/contracts",
      ]);
      if (dirtyContracts) {
        throw new Error(
          "Refusing to record a source commit while packages/contracts has uncommitted changes"
        );
      }
    },
  };
}

export function runWriteDeploymentManifest(
  argv: string[],
  deps: WriteManifestDeps = defaultDeps()
): {
  network: DeploymentNetwork | "localnet";
  manifest: DeploymentManifest | null;
} {
  const { values } = parseCliArgs(argv);

  function required(name: keyof typeof values): string {
    const raw = values[name];
    const value = typeof raw === "string" ? raw.trim() : "";
    if (!value) {
      throw new Error("Missing required --" + name + " value");
    }
    return value;
  }

  const networkValue = required("network");
  if (
    !DEPLOYMENT_SCRIPT_NETWORKS.includes(
      networkValue as (typeof DEPLOYMENT_SCRIPT_NETWORKS)[number]
    )
  ) {
    throw new Error("Unsupported network: " + networkValue);
  }
  const network = networkValue as (typeof DEPLOYMENT_SCRIPT_NETWORKS)[number];
  const isLocalnet = network === "localnet";

  const isRecordAdapter = Boolean(values["record-adapter"]);
  const activeAdapterTarget = values["set-active-adapter"]?.trim();

  if (isRecordAdapter && activeAdapterTarget) {
    throw new Error(
      "Cannot combine --record-adapter and --set-active-adapter in the same invocation"
    );
  }

  if (isLocalnet && (isRecordAdapter || activeAdapterTarget)) {
    throw new Error(
      "--record-adapter and --set-active-adapter are not supported on localnet"
    );
  }

  const manifest = isLocalnet ? null : deps.readManifest();

  if (activeAdapterTarget && manifest && network !== "localnet") {
    const ledgerRaw = required("ledger");
    if (!/^\d+$/.test(ledgerRaw)) {
      throw new Error("Invalid --ledger value: " + ledgerRaw);
    }
    const ledger = Number(ledgerRaw);
    const transaction = required("tx");
    const updated = setActiveAdapter(manifest, network, {
      activeAdapter: activeAdapterTarget,
      ledger,
      transaction,
    });
    deps.writeManifest(updated);
    return { network, manifest: updated };
  }

  // The localnet rehearsal builds from local state and writes a separate file,
  // so it skips the clean-contracts check and records a fixed source commit.
  if (!isLocalnet) {
    deps.assertCleanContracts();
  }
  const sourceCommit = isLocalnet ? "localnet" : deps.getSourceCommit();

  if (isRecordAdapter && manifest && network !== "localnet") {
    const current = manifest.contracts[network];
    const vaultAddress =
      values["vault-address"]?.trim() || current.vault.address;
    const usdc = values.usdc?.trim() || current.expectedState.usdc;

    const blendFields = [
      "blend-address",
      "blend-hash",
      "blend-salt",
      "blend-tx",
      "blend-pool",
    ] as const;
    const defindexFields = [
      "defindex-address",
      "defindex-hash",
      "defindex-salt",
      "defindex-tx",
      "defindex-vault",
    ] as const;

    const hasBlend = blendFields.some((name) => values[name]?.trim());
    const hasDefindex = defindexFields.some((name) => values[name]?.trim());

    if (hasBlend && hasDefindex) {
      throw new Error(
        "--record-adapter accepts either Blend or DeFindex metadata, not both"
      );
    }
    if (!hasBlend && !hasDefindex) {
      throw new Error(
        "--record-adapter requires either --blend-* or --defindex-* flags"
      );
    }

    const updated = hasBlend
      ? recordNetworkAdapter(manifest, network, {
          kind: "blend",
          record: {
            address: required("blend-address"),
            wasmHash: required("blend-hash"),
            salt: required("blend-salt"),
            deploymentTransaction: required("blend-tx"),
            sourceCommit,
            constructorArgs: {
              vault: vaultAddress,
              pool: required("blend-pool"),
              usdc,
            },
          },
        })
      : recordNetworkAdapter(manifest, network, {
          kind: "defindex",
          record: {
            address: required("defindex-address"),
            wasmHash: required("defindex-hash"),
            salt: required("defindex-salt"),
            deploymentTransaction: required("defindex-tx"),
            sourceCommit,
            constructorArgs: {
              vault: vaultAddress,
              defindexVault: required("defindex-vault"),
              usdc,
            },
          },
        });

    deps.writeManifest(updated);
    return { network, manifest: updated };
  }

  const vaultAddress = required("vault-address");
  const blendAddress = required("blend-address");
  const musdcAddress = required("musdc-address");
  const admin = required("admin");
  const treasury = required("treasury");
  const assetId = values["asset-id"]?.trim() || values.usdc?.trim();
  if (!assetId) {
    throw new Error("Missing required --asset-id (or --usdc) value");
  }

  const defindexNames = [
    "defindex-address",
    "defindex-hash",
    "defindex-salt",
    "defindex-tx",
    "defindex-vault",
  ] as const;
  const presentDefindex = defindexNames.filter((name) => values[name]?.trim());
  let defindexAdapter: NetworkDeployment["defindexAdapter"] = null;
  if (presentDefindex.length > 0) {
    if (presentDefindex.length !== defindexNames.length) {
      throw new Error(
        "DeFindex deployment metadata must be all-or-none; received " +
          presentDefindex.join(", ")
      );
    }
    defindexAdapter = {
      address: required("defindex-address"),
      wasmHash: required("defindex-hash"),
      salt: required("defindex-salt"),
      deploymentTransaction: required("defindex-tx"),
      sourceCommit,
      constructorArgs: {
        vault: vaultAddress,
        defindexVault: required("defindex-vault"),
        usdc,
      },
    };
  }

  const deployment: NetworkDeployment = {
    vault: {
      address: vaultAddress,
      wasmHash: required("vault-hash"),
      salt: required("vault-salt"),
      deploymentTransaction: required("vault-tx"),
      sourceCommit,
      constructorArgs: {
        admin,
        usdc: assetId,
        musdc: musdcAddress,
        adapter: blendAddress,
        treasury,
      },
    },
    blendAdapter: {
      address: blendAddress,
      wasmHash: required("blend-hash"),
      salt: required("blend-salt"),
      deploymentTransaction: required("blend-tx"),
      sourceCommit,
      constructorArgs: {
        vault: vaultAddress,
        pool: required("blend-pool"),
        usdc: assetId,
      },
    },
    defindexAdapter,
    musdc: {
      address: musdcAddress,
      wasmHash: required("musdc-hash"),
      salt: required("musdc-salt"),
      deploymentTransaction: required("musdc-tx"),
      sourceCommit,
      constructorArgs: {
        admin: vaultAddress,
        decimals: 7,
        name: tokenMeta.name,
        symbol: tokenMeta.symbol,
      },
    },
    expectedState: {
      admin,
      treasury,
      asset: assetId,
      musdc: musdcAddress,
      activeAdapter: blendAddress,
      paused: false,
    },
    adapterHistory: [],
  };

  if (!manifest || network === "localnet") {
    if (!deps.writeLocalnetDeployment) {
      throw new Error("localnet output is not configured");
    }
    deps.writeLocalnetDeployment(deployment);
    return { network: "localnet", manifest: null };
  }

  const updated = replaceNetworkDeployment(manifest, network, deployment);
  deps.writeManifest(updated);
  return { network, manifest: updated };
}

function main(): void {
  const { network } = runWriteDeploymentManifest(process.argv.slice(2));
  if (network !== "localnet") {
    console.log(
      "Updated deployment manifest for " + network + ": " + MANIFEST_PATH
    );
  }
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(__filename);

if (isMain) {
  main();
}
