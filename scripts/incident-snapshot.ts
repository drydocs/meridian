#!/usr/bin/env tsx
// Read-only incident evidence collector (see apps/docs/operations/incident-response.md).
//
// Gathers admin history, vault events, vault view state, keeper health and the
// deployed-contracts record for one vault and ledger range, and writes them to
// incident-snapshots/<network>-<vault>-<UTC timestamp>/ as snapshot.json and
// timeline.md.
//
// Read-only by construction: it never imports a signing helper, never reads a
// secret key, and never submits a transaction (asserted by a unit test).
// Exit codes: 0 = bundle written, every source ok; 1 = bundle written but at
// least one source failed or timed out (see snapshot.json "errors"); 2 = usage
// error (missing or invalid flag).

import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type {
  IncidentSnapshotBundle,
  IncidentSnapshotNetwork,
} from "../packages/stellar-sdk-helpers/src/incident-snapshot";

const USAGE =
  "Usage: pnpm tsx scripts/incident-snapshot.ts --network <testnet|mainnet> \\\n" +
  "  --vault <contract id> --from-ledger <n> --to-ledger <n> --api-base-url <url>\n" +
  "\n" +
  "Collects read-only incident evidence for one vault and ledger range into\n" +
  "incident-snapshots/<network>-<vault>-<UTC timestamp>/ as snapshot.json (all\n" +
  "sources plus any source errors) and timeline.md (admin actions and vault\n" +
  "events merged in ascending ledger order).\n" +
  "\n" +
  "Exit codes: 0 all sources ok; 1 bundle written but some source failed (see\n" +
  'the "errors" array in snapshot.json); 2 usage error.';

interface CliArgs {
  network: IncidentSnapshotNetwork;
  vault: string;
  fromLedger: number;
  toLedger: number;
  apiBaseUrl: string;
  help: boolean;
}

class UsageError extends Error {}

function parseLedger(flag: string, value: string | undefined): number {
  if (value === undefined || !/^\d+$/.test(value) || Number(value) < 1) {
    throw new UsageError(`${flag} must be a positive integer`);
  }
  return Number(value);
}

function parseArgs(argv: string[]): CliArgs {
  const args: Partial<CliArgs> = { help: false };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const [flag, inline] = arg.split("=", 2);
    const value = (): string | undefined => {
      if (inline !== undefined) return inline;
      i += 1;
      return argv[i];
    };
    switch (flag) {
      case "--help":
      case "-h":
        args.help = true;
        break;
      case "--network": {
        const v = value();
        if (v !== "testnet" && v !== "mainnet") {
          throw new UsageError('--network must be "testnet" or "mainnet"');
        }
        args.network = v;
        break;
      }
      case "--vault": {
        const v = value();
        if (!v || !/^C[A-Z2-7]{55}$/.test(v)) {
          throw new UsageError("--vault must be a contract address (C...)");
        }
        args.vault = v;
        break;
      }
      case "--from-ledger":
        args.fromLedger = parseLedger(flag, value());
        break;
      case "--to-ledger":
        args.toLedger = parseLedger(flag, value());
        break;
      case "--api-base-url": {
        const v = value();
        if (!v || !/^https?:\/\//.test(v)) {
          throw new UsageError("--api-base-url must be an http(s) URL");
        }
        args.apiBaseUrl = v;
        break;
      }
      default:
        throw new UsageError(`Unknown argument: ${arg}`);
    }
  }

  if (args.help) {
    return { help: true } as CliArgs;
  }

  const missing = (["network", "vault", "fromLedger", "toLedger", "apiBaseUrl"] as const).filter(
    (key) => args[key] === undefined
  );
  if (missing.length > 0) {
    throw new UsageError(
      `Missing required flag(s): ${missing
        .map((key) => `--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`)
        .join(", ")}`
    );
  }
  return args as CliArgs;
}

/** Directory name component for the UTC timestamp: 2026-12-17T12-05-00-000Z. */
function timestampSlug(generatedAt: string): string {
  return generatedAt.replace(/[:.]/g, "-");
}

export function outputDirectoryFor(
  bundle: Pick<IncidentSnapshotBundle, "network" | "vault" | "generatedAt">
): string {
  return join(
    "incident-snapshots",
    `${bundle.network}-${bundle.vault}-${timestampSlug(bundle.generatedAt)}`
  );
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }

  const { collectIncidentSnapshot, renderTimelineMarkdown } = await import(
    "../packages/stellar-sdk-helpers/src/incident-snapshot"
  );

  const bundle = await collectIncidentSnapshot({
    network: args.network,
    vault: args.vault,
    fromLedger: args.fromLedger,
    toLedger: args.toLedger,
    apiBaseUrl: args.apiBaseUrl,
  });

  const outputDir = outputDirectoryFor(bundle);
  await mkdir(outputDir, { recursive: true });
  const snapshotPath = join(outputDir, "snapshot.json");
  const timelinePath = join(outputDir, "timeline.md");
  await writeFile(
    snapshotPath,
    `${JSON.stringify(bundle, null, 2)}\n`,
    "utf8"
  );
  await writeFile(timelinePath, renderTimelineMarkdown(bundle), "utf8");

  const sources = Object.keys(bundle.sources).length;
  console.log(
    [
      `Incident snapshot for ${bundle.vault} (${bundle.network}), ` +
        `ledgers ${bundle.ledgerRange.from}-${bundle.ledgerRange.to}`,
      `Bundle: ${resolve(outputDir)}`,
      `  ${snapshotPath} (${sources} source(s) collected)`,
      `  ${timelinePath} (${bundle.timeline.length} timeline event(s))`,
    ].join("\n")
  );

  if (bundle.errors.length > 0) {
    for (const error of bundle.errors) {
      console.error(`[incident-snapshot] source failed: ${error.source}: ${error.message}`);
    }
    process.exitCode = 1;
  }
}

main().catch((err) => {
  if (err instanceof UsageError) {
    console.error(`[incident-snapshot] ${err.message}`);
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  console.error(
    "[incident-snapshot] failed:",
    err instanceof Error ? err.message : String(err)
  );
  process.exitCode = 1;
});
