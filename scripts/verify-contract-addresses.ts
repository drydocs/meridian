#!/usr/bin/env tsx
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Account,
  Contract,
  TransactionBuilder,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";
import {
  DEPLOYMENT_ASSETS,
  DEPLOYMENT_NETWORKS,
  deploymentStateMismatches,
  manifestVsConstantsMismatches,
  parseDeploymentManifest,
  type DefindexAdapterDeployment,
  type DeploymentManifest,
  type DeploymentNetwork,
  type LiveContractSnapshot,
  type LiveDeploymentSnapshot,
  type NetworkDeployment,
  type VaultDeployment,
} from "../packages/shared/src/deployment-manifest";
import {
  STELLAR_NETWORKS,
  VAULT_REGISTRY,
} from "../packages/shared/src/constants";
import {
  KNOWN_POOLS,
  type KnownBlendPoolMeta,
} from "../packages/stellar-sdk-helpers/src/known-pools";

const REPO_ROOT = join(__dirname, "..");
const CONTRACTS_DIR = join(REPO_ROOT, "packages", "contracts");
const BUILD_DIR = join(CONTRACTS_DIR, "target", "wasm32v1-none", "release");
const MANIFEST_PATH = join(
  REPO_ROOT,
  "packages",
  "shared",
  "deployed-contracts.json"
);
const MANIFEST_REPO_PATH = "packages/shared/deployed-contracts.json";

type Action = "pass" | "fail" | "build";

interface Decision {
  action: Action;
  message: string;
  buildNetworks: DeploymentNetwork[];
}

function sha256(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function retry<T>(
  operation: () => Promise<T>,
  attempts = 3,
  delayMs = 3000
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        console.warn(
          "  attempt " +
            attempt +
            "/" +
            attempts +
            " failed, retrying in " +
            delayMs +
            "ms..."
        );
        await sleep(delayMs);
      }
    }
  }
  throw lastError;
}

function loadManifest(): DeploymentManifest {
  if (!existsSync(MANIFEST_PATH)) {
    throw new Error("Deployment manifest not found at " + MANIFEST_PATH);
  }
  return parseDeploymentManifest(
    JSON.parse(readFileSync(MANIFEST_PATH, "utf8"))
  );
}

function git(args: string[]): string {
  return execFileSync("git", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
  }).trim();
}

function gitOrNull(args: string[]): string | null {
  try {
    return git(args);
  } catch {
    return null;
  }
}

function wasManifestEdited(baseSha: string): boolean {
  return git(["diff", "--name-only", baseSha, "HEAD"])
    .split("\n")
    .includes(MANIFEST_REPO_PATH);
}

function readVaultAddressesAt(
  sha: string
): Record<DeploymentNetwork, Record<string, string>> | null {
  const source = gitOrNull(["show", sha + ":" + MANIFEST_REPO_PATH]);
  if (source === null) {
    return null;
  }
  try {
    const parsed = parseDeploymentManifest(JSON.parse(source));
    const result: Record<DeploymentNetwork, Record<string, string>> = {
      testnet: {},
      mainnet: {},
    };
    for (const network of DEPLOYMENT_NETWORKS) {
      for (const asset of DEPLOYMENT_ASSETS) {
        const entry = parsed.contracts[network].vaults[asset];
        if (entry) {
          result[network][asset] = entry.vault.address;
        }
      }
    }
    return result;
  } catch {
    return null;
  }
}

function checkInternalConsistency(): string | null {
  for (const network of DEPLOYMENT_NETWORKS) {
    const constantsVault = VAULT_REGISTRY[network].USDC?.vault;
    const knownPoolVault = KNOWN_POOLS[network]["meridian-usdc"]?.contractId;
    if (knownPoolVault && knownPoolVault !== constantsVault) {
      return (
        "VAULT_REGISTRY." +
        network +
        ".USDC.vault and KNOWN_POOLS." +
        network +
        "[meridian-usdc].contractId disagree: " +
        constantsVault +
        " vs " +
        knownPoolVault
      );
    }
  }
  return null;
}

function networkVaultAddressesChanged(
  previous: Record<string, string>,
  current: NetworkDeployment
): boolean {
  for (const asset of DEPLOYMENT_ASSETS) {
    const prevAddress = previous[asset];
    const currAddress = current.vaults[asset]?.vault.address;
    if (prevAddress !== currAddress) {
      return true;
    }
  }
  return false;
}

function decide(manifest: DeploymentManifest): Decision {
  const consistencyError = checkInternalConsistency();
  if (consistencyError) {
    return { action: "fail", message: consistencyError, buildNetworks: [] };
  }

  const mismatches = manifestVsConstantsMismatches(manifest);
  if (mismatches.length > 0) {
    return {
      action: "fail",
      message:
        "Deployment manifest and checked-in constants disagree:\n  " +
        mismatches.join("\n  "),
      buildNetworks: [],
    };
  }

  const baseSha = process.env.VERIFY_BASE_SHA?.trim();
  if (!baseSha) {
    return {
      action: "build",
      message: "Manual audit: verify every recorded deployment against source.",
      buildNetworks: [...DEPLOYMENT_NETWORKS],
    };
  }

  if (!wasManifestEdited(baseSha)) {
    return {
      action: "pass",
      message:
        "Deployment manifest unchanged and addresses match checked-in constants.",
      buildNetworks: [],
    };
  }

  const previousVaults = readVaultAddressesAt(baseSha);
  const buildNetworks = DEPLOYMENT_NETWORKS.filter(
    (network) =>
      previousVaults === null ||
      networkVaultAddressesChanged(
        previousVaults[network],
        manifest.contracts[network]
      )
  );
  if (buildNetworks.length === 0) {
    return {
      action: "pass",
      message:
        "Deployment metadata changed without a vault redeployment; no source rebuild is needed.",
      buildNetworks: [],
    };
  }

  return {
    action: "build",
    message:
      "New deployment recorded for " +
      buildNetworks.join(", ") +
      "; verify its bytecode against this source tree.",
    buildNetworks,
  };
}

function setOutput(key: string, value: string): void {
  const outputFile = process.env.GITHUB_OUTPUT;
  if (outputFile) {
    appendFileSync(outputFile, key + "=" + value + "\n");
  }
}

function nativeStorageValue(
  value: unknown
): string | number | boolean | undefined {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "bigint") {
    const numberValue = Number(value);
    return Number.isSafeInteger(numberValue) ? numberValue : value.toString();
  }
  return undefined;
}

async function fetchContractSnapshot(
  server: rpc.Server,
  address: string
): Promise<LiveContractSnapshot> {
  return retry(async () => {
    const response = await server.getLedgerEntries(
      new Contract(address).getFootprint()
    );
    const entry = response.entries[0];
    if (!entry) {
      throw new Error("Contract instance not found: " + address);
    }

    const instance = entry.val.contractData().val().instance();
    const storage: LiveContractSnapshot["storage"] = {};
    for (const item of instance.storage() ?? []) {
      const key = scValToNative(item.key());
      const value = nativeStorageValue(scValToNative(item.val()));
      if (typeof key === "string" && value !== undefined) {
        storage[key] = value;
      }
    }

    return {
      wasmHash: instance.executable().wasmHash().toString("hex"),
      storage,
    };
  });
}

async function fetchLiveVaultDeployment(
  deployment: VaultDeployment,
  defindexAdapter: DefindexAdapterDeployment | null,
  network: DeploymentNetwork
): Promise<LiveDeploymentSnapshot> {
  const server = new rpc.Server(STELLAR_NETWORKS[network].rpcUrl, {
    timeout: 20_000,
  });
  const [vault, blendAdapter, liveDefindexAdapter, musdc] = await Promise.all([
    fetchContractSnapshot(server, deployment.vault.address),
    fetchContractSnapshot(server, deployment.blendAdapter.address),
    defindexAdapter
      ? fetchContractSnapshot(server, defindexAdapter.address)
      : Promise.resolve(null),
    fetchContractSnapshot(server, deployment.musdc.address),
  ]);
  return {
    vault,
    blendAdapter,
    defindexAdapter: liveDefindexAdapter,
    musdc,
  };
}

const SIM_SOURCE_ACCOUNT =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

async function fetchBlendReserveList(
  server: rpc.Server,
  passphrase: string,
  poolContractId: string
): Promise<string[]> {
  return retry(async () => {
    const tx = new TransactionBuilder(new Account(SIM_SOURCE_ACCOUNT, "0"), {
      fee: "100",
      networkPassphrase: passphrase,
    })
      .addOperation(new Contract(poolContractId).call("get_reserve_list"))
      .setTimeout(30)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
      const detail =
        "error" in sim && typeof sim.error === "string"
          ? sim.error
          : "simulation failed";
      throw new Error(
        `get_reserve_list failed for Blend pool ${poolContractId}: ${detail}`
      );
    }
    const native = scValToNative(sim.result.retval);
    if (
      !Array.isArray(native) ||
      !native.every((item) => typeof item === "string")
    ) {
      throw new Error(
        `get_reserve_list returned unexpected value for Blend pool ${poolContractId}`
      );
    }
    return native;
  });
}

async function verifyBlendPools(network: DeploymentNetwork): Promise<string[]> {
  const blendPools = Object.values(KNOWN_POOLS[network]).filter(
    (pool): pool is KnownBlendPoolMeta => pool.protocol === "blend"
  );
  if (blendPools.length === 0) {
    return [];
  }

  const net = STELLAR_NETWORKS[network];
  const server = new rpc.Server(net.rpcUrl, { timeout: 20_000 });
  const reservesByPool = new Map<string, string[] | Error>();

  for (const contractId of new Set(blendPools.map((p) => p.contractId))) {
    try {
      reservesByPool.set(
        contractId,
        await fetchBlendReserveList(server, net.passphrase, contractId)
      );
    } catch (error) {
      reservesByPool.set(
        contractId,
        error instanceof Error ? error : new Error(String(error))
      );
    }
  }

  const failures: string[] = [];
  for (const pool of blendPools) {
    const result = reservesByPool.get(pool.contractId);
    if (result instanceof Error) {
      failures.push(
        `Blend pool ${pool.id} (${pool.contractId}): ${result.message}`
      );
      continue;
    }
    if (!result || !result.includes(pool.assetId)) {
      failures.push(
        `Blend pool ${pool.id} (${pool.contractId}): expected asset ${pool.asset} (${pool.assetId}) in reserve list [${(result ?? []).join(", ")}]`
      );
      continue;
    }
    console.log(
      `  OK: Blend pool ${pool.id} (${pool.contractId}) includes ${pool.asset} (${pool.assetId}).`
    );
  }
  return failures;
}

function resolveActiveAdapter(deployment: NetworkDeployment): {
  label: string;
  address: string;
} {
  const active = deployment.expectedState.activeAdapter;
  if (deployment.blendAdapter.address === active) {
    return { label: "Blend adapter", address: active };
  }
  if (deployment.defindexAdapter?.address === active) {
    return { label: "DeFindex adapter", address: active };
  }
  throw new Error(
    "Active adapter " + active + " is not recorded in this deployment"
  );
}

async function verifyLiveState(manifest: DeploymentManifest): Promise<void> {
  let failed = false;
  for (const network of DEPLOYMENT_NETWORKS) {
    const deployment = manifest.contracts[network];
    const activeAdapter = resolveActiveAdapter(deployment);
    console.log(
      "Reading live " +
        network +
        " deployment (active adapter: " +
        activeAdapter.label +
        " " +
        activeAdapter.address +
        ")..."
    );
    const live = await fetchLiveDeployment(deployment, network);
    const mismatches = deploymentStateMismatches(deployment, live);
    const liveAdapter = live.vault.storage.ADAPTER;
    if (liveAdapter !== activeAdapter.address) {
      const activeMismatch =
        "vault.activeAdapter (" +
        activeAdapter.label +
        "): expected " +
        activeAdapter.address +
        ", found " +
        String(liveAdapter ?? null);
      if (!mismatches.some((m) => m.startsWith("vault.activeAdapter:"))) {
        mismatches.push(activeMismatch);
      }
    }
    if (mismatches.length === 0) {
      console.log(
        "  OK: bytecode, wiring, admin, treasury, pause state, and active " +
          activeAdapter.label +
          " match."
      );
      const mismatches = deploymentStateMismatches(
        vaultDeployment,
        live,
        defindexAdapter
      );
      if (mismatches.length === 0) {
        console.log(
          "  OK: bytecode, wiring, admin, treasury, and pause state match."
        );
      } else {
        failed = true;
        console.error(`  ${network} ${asset} deployment drift:`);
        for (const mismatch of mismatches) {
          console.error("    - " + mismatch);
        }
      }
    }

    const blendFailures = await verifyBlendPools(network);
    if (blendFailures.length > 0) {
      failed = true;
      console.error("  " + network + " Blend pool verification failed:");
      for (const failure of blendFailures) {
        console.error("    - " + failure);
      }
    }
  }
  if (failed) {
    throw new Error("Live deployment verification failed");
  }
}

function builtContracts(
  deployment: NetworkDeployment
): Array<{ label: string; path: string; expectedHash: string }> {
  const contracts: Array<{
    label: string;
    path: string;
    expectedHash: string;
  }> = [];
  for (const asset of DEPLOYMENT_ASSETS) {
    const vaultDeployment = deployment.vaults[asset];
    if (!vaultDeployment) {
      continue;
    }
    contracts.push(
      {
        label: `${asset} vault`,
        path: join(BUILD_DIR, "meridian_vault.wasm"),
        expectedHash: vaultDeployment.vault.wasmHash,
      },
      {
        label: `${asset} Blend adapter`,
        path: join(BUILD_DIR, "meridian_blend_adapter.wasm"),
        expectedHash: vaultDeployment.blendAdapter.wasmHash,
      },
      {
        label: `${asset} share token`,
        path: join(BUILD_DIR, "meridian_musdc_token.wasm"),
        expectedHash: vaultDeployment.musdc.wasmHash,
      }
    );
  }
  if (deployment.defindexAdapter) {
    contracts.push({
      label: "DeFindex adapter",
      path: join(BUILD_DIR, "meridian_defindex_adapter.wasm"),
      expectedHash: deployment.defindexAdapter.wasmHash,
    });
  }
  return contracts;
}

function verifyBuiltBytecode(
  manifest: DeploymentManifest,
  networks: DeploymentNetwork[],
  build: boolean
): void {
  if (build) {
    console.log("Building contracts from source...");
    execFileSync("stellar", ["contract", "build"], {
      cwd: CONTRACTS_DIR,
      stdio: "inherit",
    });
  } else {
    console.log("Using WASM already staged by the reproducible build check...");
  }

  let failed = false;
  for (const network of networks) {
    console.log("Checking source build for " + network + "...");
    for (const contract of builtContracts(manifest.contracts[network])) {
      if (!existsSync(contract.path)) {
        throw new Error("Expected built WASM not found: " + contract.path);
      }
      const builtHash = sha256(contract.path);
      if (builtHash !== contract.expectedHash) {
        failed = true;
        console.error(
          "  " +
            contract.label +
            ": expected " +
            contract.expectedHash +
            ", built " +
            builtHash
        );
      } else {
        console.log("  " + contract.label + ": " + builtHash + " (OK)");
      }
    }
  }
  if (failed) {
    throw new Error("Source-built bytecode does not match the manifest");
  }
}

async function main(): Promise<void> {
  const manifest = loadManifest();
  const decision = decide(manifest);
  const mode = process.argv.includes("--live")
    ? "live"
    : process.argv.includes("--verify-bytecode") ||
        process.argv.includes("--verify")
      ? "bytecode"
      : "plan";

  if (decision.action === "fail") {
    throw new Error(decision.message);
  }

  if (mode === "live") {
    await verifyLiveState(manifest);
    return;
  }

  console.log(decision.message);
  if (mode === "plan") {
    setOutput("needs_build", decision.action === "build" ? "true" : "false");
    return;
  }

  if (decision.action === "build") {
    verifyBuiltBytecode(
      manifest,
      decision.buildNetworks,
      !process.argv.includes("--no-build")
    );
  } else {
    console.log("No source build required.");
  }
}

const isDirectRun =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
