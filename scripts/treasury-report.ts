#!/usr/bin/env tsx
import { rpc } from "@stellar/stellar-sdk";
import {
  CONTRACT_ADDRESSES,
  STELLAR_NETWORKS,
  treasuryFeesToCsv,
} from "../packages/shared/src";
import {
  collectTreasuryFees,
  TREASURY_DEFAULT_LOOKBACK_LEDGERS,
} from "../packages/stellar-sdk-helpers/src/treasury";

type NetworkName = "mainnet" | "testnet";

interface CliArgs {
  network: NetworkName;
  vault?: string;
  fromLedger?: number;
  toLedger?: number;
  help: boolean;
}

const USAGE =
  "Usage: pnpm treasury:report [--network mainnet|testnet] [--vault C...] " +
  "[--from-ledger N] [--to-ledger N]\n" +
  "Writes perf_fee rows as CSV to stdout; the treasury and balance go to stderr.";

function parseLedger(flag: string, value: string | undefined): number {
  if (value === undefined || !/^\d+$/.test(value) || Number(value) < 1) {
    throw new Error(`${flag} must be a positive integer`);
  }
  return Number(value);
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { network: "mainnet", help: false };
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
        if (v !== "mainnet" && v !== "testnet") {
          throw new Error('--network must be "mainnet" or "testnet"');
        }
        args.network = v;
        break;
      }
      case "--vault": {
        const v = value();
        if (!v || !/^C[A-Z2-7]{55}$/.test(v)) {
          throw new Error("--vault must be a contract address (C...)");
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
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }

  const network = STELLAR_NETWORKS[args.network];
  const addresses = CONTRACT_ADDRESSES[args.network];
  const contractId = args.vault ?? addresses.vault;

  let toLedger = args.toLedger;
  if (toLedger === undefined) {
    toLedger = (await new rpc.Server(network.rpcUrl).getLatestLedger())
      .sequence;
  }
  const fromLedger =
    args.fromLedger ??
    Math.max(1, toLedger - TREASURY_DEFAULT_LOOKBACK_LEDGERS + 1);

  const report = await collectTreasuryFees({
    contractId,
    network,
    fromLedger,
    toLedger,
    shareTokenId: addresses.musdc,
  });

  process.stdout.write(treasuryFeesToCsv(report.events));
  console.error(
    [
      `vault ${contractId} (${args.network}), ledgers ${fromLedger}-${toLedger}`,
      `treasury ${report.treasury}`,
      `treasury mUSDC balance (stroops) ${report.treasuryShareBalance}`,
      `${report.events.length} perf_fee events, fee ${report.totals.feeStroops}, ` +
        `treasury shares ${report.totals.treasurySharesStroops}`,
      `${report.events.filter((row) => row.treasuryMismatch).length} events ` +
        `paid to an address other than the current treasury`,
    ].join("\n")
  );
}

main().catch((err) => {
  console.error(
    "[treasury-report] failed:",
    err instanceof Error ? err.message : String(err)
  );
  process.exitCode = 1;
});
