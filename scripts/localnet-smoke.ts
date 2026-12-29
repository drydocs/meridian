#!/usr/bin/env tsx
/**
 * Localnet smoke test (#1621).
 *
 * Reads the localnet deployment manifest written by localnet-rehearsal.sh,
 * cross-checks every recorded address against live on-chain state through the
 * installed Stellar CLI, exercises the vault's health and preview entry points
 * (which execute the real adapter's live rate math), and asserts that
 * migrate_adapter fails with MigrationCooldownNotMet while the cooldown is
 * still running.
 *
 * Environment variables (set by localnet-rehearsal.sh):
 *   MANIFEST_OUT       Path to the localnet deployment JSON.
 *   RPC_URL            Soroban RPC URL for the local network.
 *   NETWORK_PASS       Network passphrase.
 *   ADMIN_KEY          Secret key of the vault admin, used to sign.
 *   TARGET_ADAPTER_ID  A second, validly wired adapter deployed as the
 *                      migration target for the cooldown assertion.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

interface LocalnetDeployment {
  vault: { address: string };
  blendAdapter: { address: string };
  musdc: { address: string };
  expectedState: {
    admin: string;
    usdc: string;
    musdc: string;
    activeAdapter: string;
    paused: boolean;
  };
}

const REPO_ROOT = join(import.meta.dirname, "..");
const MANIFEST_OUT =
  process.env.MANIFEST_OUT ??
  join(REPO_ROOT, "packages", "shared", "deployed-contracts.localnet.json");
const RPC_URL = process.env.RPC_URL ?? "http://localhost:8000/soroban/rpc";
const NETWORK_PASS =
  process.env.NETWORK_PASS ?? "Standalone Network ; February 2017";
const TARGET_ADAPTER_ID = process.env.TARGET_ADAPTER_ID ?? "";

const raw = JSON.parse(readFileSync(MANIFEST_OUT, "utf8")) as {
  network: string;
  deployment: LocalnetDeployment;
};
const { deployment } = raw;

if (raw.network !== "localnet") {
  fail(`manifest records network "${raw.network}", expected "localnet"`);
}
if (!TARGET_ADAPTER_ID) {
  fail("TARGET_ADAPTER_ID is required for the cooldown assertion");
}

const NETWORK_FLAGS = [
  "--rpc-url",
  RPC_URL,
  "--network-passphrase",
  NETWORK_PASS,
];

console.log("=== Localnet Smoke Test ===");
console.log("Vault:         ", deployment.vault.address);
console.log("Blend adapter: ", deployment.blendAdapter.address);
console.log("mUSDC:         ", deployment.musdc.address);
console.log("Target adapter:", TARGET_ADAPTER_ID);
console.log("RPC URL:       ", RPC_URL);
console.log("");

// ---------------------------------------------------------------------------
// Static manifest checks
// ---------------------------------------------------------------------------

function fail(message: string): never {
  console.error(`Smoke test FAILED: ${message}`);
  process.exit(1);
}

function assertValidAddress(label: string, address: string): void {
  if (!/^C[A-Z2-7]{55}$/.test(address)) {
    fail(`${label} is not a valid contract address: ${address}`);
  }
  console.log(`✓ ${label}: ${address.slice(0, 8)}...${address.slice(-6)}`);
}

assertValidAddress("vault", deployment.vault.address);
assertValidAddress("blendAdapter", deployment.blendAdapter.address);
assertValidAddress("musdc", deployment.musdc.address);
assertValidAddress("targetAdapter", TARGET_ADAPTER_ID);

if (
  deployment.expectedState.activeAdapter !== deployment.blendAdapter.address
) {
  fail(
    `expectedState.activeAdapter (${deployment.expectedState.activeAdapter}) ` +
      `does not match blendAdapter.address (${deployment.blendAdapter.address})`
  );
}
console.log("✓ activeAdapter matches blendAdapter.address");
console.log("");

// ---------------------------------------------------------------------------
// On-chain reads through the Stellar CLI
// ---------------------------------------------------------------------------

// The CLI signs with this secret, so it must be the admin signing key, not
// the public address recorded in the manifest.
const INVOKE_SOURCE = process.env.ADMIN_KEY ?? "";
if (!INVOKE_SOURCE) {
  fail("ADMIN_KEY (the admin secret) is required to sign invocations");
}

/**
 * Invokes a contract function read-only. Returns the CLI's combined output
 * with surrounding quotes/whitespace trimmed, e.g. `"CABC..."` → `CABC...`.
 */
function invokeRead(
  contractId: string,
  fn: string,
  args: string[] = []
): string {
  const out = execFileSync(
    "stellar",
    [
      "contract",
      "invoke",
      ...NETWORK_FLAGS,
      "--source",
      INVOKE_SOURCE,
      "--id",
      contractId,
      "--",
      fn,
      ...args,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  );
  return out
    .trim()
    .replace(/^"+|"+$/g, "")
    .trim();
}

/**
 * Submits a state-changing contract call as a signed transaction. `--send yes`
 * forces submission instead of a simulation only. Throws on failure.
 */
function invokeWrite(
  contractId: string,
  fn: string,
  args: string[] = []
): string {
  return execFileSync(
    "stellar",
    [
      "contract",
      "invoke",
      ...NETWORK_FLAGS,
      "--source",
      INVOKE_SOURCE,
      "--send",
      "yes",
      "--id",
      contractId,
      "--",
      fn,
      ...args,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  ).trim();
}

/**
 * Invokes a contract function whose failure is expected; returns the CLI's
 * combined output for substring assertions. Rethrows nothing: a *success*
 * is itself the failure signal callers check for.
 */
function invokeExpectFailure(
  contractId: string,
  fn: string,
  args: string[]
): string {
  try {
    execFileSync(
      "stellar",
      [
        "contract",
        "invoke",
        ...NETWORK_FLAGS,
        "--source",
        INVOKE_SOURCE,
        "--id",
        contractId,
        "--",
        fn,
        ...args,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    );
    return "";
  } catch (err) {
    const errorWithOutput = err as { stderr?: string; stdout?: string };
    return `${errorWithOutput.stdout ?? ""}\n${errorWithOutput.stderr ?? ""}`;
  }
}

function expectEqual(label: string, actual: string, expected: string): void {
  if (actual !== expected) {
    fail(`${label}: on-chain value ${actual} != manifest value ${expected}`);
  }
  console.log(`✓ ${label} matches the manifest`);
}

function expectContains(label: string, haystack: string, needle: string): void {
  if (!haystack.includes(needle)) {
    fail(`${label}: output did not contain "${needle}":\n${haystack}`);
  }
  console.log(`✓ ${label}: contains "${needle}"`);
}

// Manifest ↔ live wiring cross-checks (each read exercises the deployed
// constructor state, the same invariants the stack verified at deploy time).
expectEqual(
  "vault admin",
  invokeRead(deployment.vault.address, "get_admin"),
  deployment.expectedState.admin
);
expectEqual(
  "vault adapter",
  invokeRead(deployment.vault.address, "get_adapter"),
  deployment.blendAdapter.address
);
expectEqual(
  "vault paused",
  invokeRead(deployment.vault.address, "is_paused"),
  String(deployment.expectedState.paused)
);
expectEqual(
  "musdc admin",
  invokeRead(deployment.musdc.address, "admin"),
  deployment.vault.address
);
expectEqual(
  "musdc supply",
  invokeRead(deployment.musdc.address, "total_supply"),
  "0"
);
expectEqual(
  "adapter usdc wiring",
  invokeRead(deployment.blendAdapter.address, "get_usdc"),
  deployment.expectedState.usdc
);
expectEqual(
  "adapter vault wiring",
  invokeRead(deployment.blendAdapter.address, "get_vault"),
  deployment.vault.address
);

// get_health: a live, adapter-calling read of the whole stack.
expectContains(
  "vault get_health",
  invokeRead(deployment.vault.address, "get_health"),
  "total_shares"
);

// Deposit pricing previews execute the real adapter's live reserve math end
// to end. The admin is funded with test USDC by localnet-rehearsal.sh.
const previewDeposit = invokeRead(deployment.vault.address, "preview_deposit", [
  "--amount",
  "10000000",
]);
const previewDepositShares = Number(previewDeposit);
if (!Number.isFinite(previewDepositShares) || previewDepositShares <= 0) {
  fail(
    `preview_deposit returned a non-positive share count: ${previewDeposit}`
  );
}
console.log(
  `✓ preview_deposit priced 1 USDC at ${previewDepositShares} shares`
);

// Real deposit from the funded admin. The vault returns the minted mUSDC
// share count from deposit(caller, amount, min_shares_out).
const depositOutput = invokeWrite(deployment.vault.address, "deposit", [
  "--caller",
  deployment.expectedState.admin,
  "--amount",
  "10000000",
  "--min_shares_out",
  "0",
]);
const mintedShares = depositOutput.replace(/^"+|"+$/g, "").trim();
if (!/^\d+$/.test(mintedShares) || BigInt(mintedShares) <= BigInt(0)) {
  fail(`deposit returned a non-positive share count: ${depositOutput}`);
}
console.log(`✓ deposit minted ${mintedShares} shares for the admin`);

// preview_withdraw returns a WithdrawPreview struct as JSON.
const withdrawOutput = invokeRead(
  deployment.vault.address,
  "preview_withdraw",
  ["--holder", deployment.expectedState.admin, "--shares", mintedShares]
);
let withdrawPreview: { assets_out?: unknown };
try {
  withdrawPreview = JSON.parse(withdrawOutput) as { assets_out?: unknown };
} catch {
  fail(`preview_withdraw did not return JSON: ${withdrawOutput}`);
}
const assetsOut = withdrawPreview.assets_out;
const assetsOutText =
  typeof assetsOut === "string" || typeof assetsOut === "number"
    ? String(assetsOut)
    : "";
if (!/^\d+$/.test(assetsOutText) || BigInt(assetsOutText) <= BigInt(0)) {
  fail(
    `preview_withdraw assets_out is not a positive integer: ${withdrawOutput}`
  );
}
console.log(`✓ preview_withdraw assets_out is positive (${assetsOutText})`);

// begin_migration against the distinct, validly wired target must be accepted,
// and migrate_adapter must then fail while the cooldown ledger gap is running.
try {
  invokeWrite(deployment.vault.address, "begin_migration", [
    "--caller",
    deployment.expectedState.admin,
    "--new_adapter",
    TARGET_ADAPTER_ID,
  ]);
} catch (err) {
  const e = err as { stderr?: string; message?: string };
  fail(`begin_migration failed:\n${e.stderr ?? e.message ?? String(err)}`);
}
console.log("✓ begin_migration accepted the target adapter");

// The Stellar CLI reports simulation failures as the numeric contract code
// (ContractError::MigrationCooldownNotMet = 20) rather than the variant name,
// so the assertion accepts either form.
const cooldownOutput = invokeExpectFailure(
  deployment.vault.address,
  "migrate_adapter",
  [
    "--caller",
    deployment.expectedState.admin,
    "--new_adapter",
    TARGET_ADAPTER_ID,
    "--max_slippage_bps",
    "100",
  ]
);
if (
  !cooldownOutput.includes("MigrationCooldownNotMet") &&
  !cooldownOutput.includes("Error(Contract, #20)")
) {
  fail(
    `migrate_adapter cooldown rejection: output did not contain MigrationCooldownNotMet or Error(Contract, #20):\n${cooldownOutput}`
  );
}
console.log("✓ migrate_adapter cooldown rejection: MigrationCooldownNotMet");

console.log("");
console.log("=== All smoke checks passed ===");
console.log(
  "Vault, adapter and mUSDC wiring matches the manifest on-chain, health" +
    " and pricing previews answered, and the migration cooldown was enforced."
);
console.log("Network passphrase:", NETWORK_PASS);
