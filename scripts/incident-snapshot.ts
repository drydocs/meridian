#!/usr/bin/env tsx
// Read-only incident evidence collection for the Meridian vault (issue #1570).
//
// Gathers admin history, vault events, vault view functions, keeper health and
// the deployed-contracts entry for one network into a timestamped bundle. It
// never imports a signing helper, never reads a secret key, and never submits a
// transaction: every call below is a read or a simulation.

import { join } from "node:path";
import { STELLAR_NETWORKS } from "../packages/shared/src/constants";
import {
  collectIncidentSnapshot,
  createVaultViewReader,
  DEFAULT_SOURCE_TIMEOUT_MS,
  fetchKeeperHealth,
  INCIDENT_SNAPSHOT_USAGE,
  IncidentSnapshotUsageError,
  loadDeployedContractsEntry,
  parseIncidentSnapshotArgs,
  writeIncidentSnapshotBundle,
  type IncidentSnapshotDeps,
  type ParsedIncidentSnapshotArgs,
} from "../packages/stellar-sdk-helpers/src/incident-snapshot";
import { getRpcAdminHistory } from "../packages/stellar-sdk-helpers/src/admin-history";
import { getVaultEvents } from "../packages/stellar-sdk-helpers/src/vault-events";

function parseOrExit(argv: string[]): ParsedIncidentSnapshotArgs {
  try {
    return parseIncidentSnapshotArgs(argv);
  } catch (err) {
    if (err instanceof IncidentSnapshotUsageError) {
      console.error(`[incident-snapshot] ${err.message}`);
      console.error(INCIDENT_SNAPSHOT_USAGE);
      process.exit(2);
    }
    throw err;
  }
}

async function main(): Promise<void> {
  const parsed = parseOrExit(process.argv.slice(2));
  if (parsed.help || !parsed.args) {
    console.log(INCIDENT_SNAPSHOT_USAGE);
    return;
  }
  const args = parsed.args;
  const network = STELLAR_NETWORKS[args.network];

  const deps: IncidentSnapshotDeps = {
    network,
    getRpcAdminHistory,
    getVaultEvents,
    readVaultView: createVaultViewReader({
      rpcUrl: network.rpcUrl,
      vault: args.vault,
      networkPassphrase: network.passphrase,
      timeoutMs: DEFAULT_SOURCE_TIMEOUT_MS,
    }),
    fetchKeeperHealth: (apiBaseUrl) => fetchKeeperHealth(apiBaseUrl),
    loadDeployedContracts: (networkName) =>
      loadDeployedContractsEntry(networkName),
    env: process.env,
    now: () => new Date(),
  };

  const bundle = await collectIncidentSnapshot({ args, deps });
  const directory = writeIncidentSnapshotBundle(
    join(process.cwd(), "incident-snapshots"),
    bundle
  );

  console.log(`[incident-snapshot] wrote ${directory}`);
  for (const error of bundle.errors) {
    console.error(
      `[incident-snapshot] ${error.source} failed: ${error.message}`
    );
  }
  if (bundle.exitCode !== 0) {
    console.error(
      `[incident-snapshot] ${bundle.errors.length} source(s) failed; the bundle is incomplete`
    );
  }
  process.exitCode = bundle.exitCode;
}

main().catch((err) => {
  console.error(
    "[incident-snapshot] failed:",
    err instanceof Error ? err.message : String(err)
  );
  process.exitCode = 1;
});
