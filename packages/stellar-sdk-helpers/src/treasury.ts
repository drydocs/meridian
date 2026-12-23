import { Address } from "@stellar/stellar-sdk";
import { VAULT_REGISTRY } from "@meridian/shared";
import { passphraseFor, toBigInt } from "./internal";
import { createPooledRpcServer } from "./rpc-pool";
import { simulateView } from "./tx";
import type { StellarNetwork } from "./types";
import {
  getVaultEvents,
  VAULT_EVENTS_DEFAULT_PAGE_SIZE,
  VAULT_EVENTS_MAX_LEDGER_RANGE,
  type VaultEvent,
} from "./vault-events";

/** The vault predates the performance fee, so it has no `get_treasury`. */
export class TreasuryUnavailableError extends Error {
  constructor(contractId: string) {
    super(
      `Vault ${contractId} has no get_treasury: it was deployed before the performance fee, so there is no treasury to report`
    );
    this.name = "TreasuryUnavailableError";
  }
}

const MISSING_FUNCTION_PATTERN =
  /MissingValue|MissingContractFunction|non-existent contract function/i;

/** About one day of ledgers: the window of the Treasury Operations daily check. */
export const TREASURY_DEFAULT_LOOKBACK_LEDGERS = 17_280;

export interface TreasuryFeeRow {
  id: string;
  ledger: number;
  txHash: string;
  /** Position of the event within its ledger, from the RPC event id. */
  eventIndex: number;
  timestamp?: string;
  caller: string;
  treasury: string;
  /** USDC stroops. */
  fee: string;
  /** mUSDC stroops. */
  treasuryShares: string;
  /** True when the event's treasury is not the vault's current `get_treasury`. */
  treasuryMismatch: boolean;
}

export interface TreasurySummary {
  treasury: string;
  /** The treasury's mUSDC balance in stroops. */
  treasuryShareBalance: string;
  events: TreasuryFeeRow[];
  /** Sums over `events` only, so each page carries its own totals. */
  totals: { feeStroops: string; treasurySharesStroops: string };
  /** Absent once the range is exhausted. */
  nextCursor?: string;
}

export interface FetchTreasurySummaryOptions {
  contractId: string;
  network: StellarNetwork;
  /** First page only. Defaults to the last `TREASURY_DEFAULT_LOOKBACK_LEDGERS`. */
  startLedger?: number;
  /** First page only. Defaults to the latest ledger, capped by the RPC range limit. */
  endLedger?: number;
  /** Continues a previous page; replaces `startLedger` and `endLedger`. */
  cursor?: string;
  pageSize?: number;
  /** mUSDC token contract. Defaults to the deployed address for the network. */
  shareTokenId?: string;
}

/** The trailing segment of an RPC event id is the event's index in its ledger. */
export function parseEventIndex(eventId: string): number {
  const match = /-(\d+)$/.exec(eventId);
  return match ? Number(match[1]) : 0;
}

export function toTreasuryFeeRows(
  events: readonly VaultEvent[],
  currentTreasury: string
): TreasuryFeeRow[] {
  const rows: TreasuryFeeRow[] = [];
  for (const event of events) {
    if (event.type !== "performance_fee") continue;
    rows.push({
      id: event.id,
      ledger: event.ledgerSequence,
      txHash: event.transactionHash,
      eventIndex: parseEventIndex(event.id),
      ...(event.timestamp ? { timestamp: event.timestamp.toISOString() } : {}),
      caller: event.caller,
      treasury: event.treasury,
      fee: event.fee,
      treasuryShares: event.treasuryShares,
      treasuryMismatch: event.treasury !== currentTreasury,
    });
  }
  return rows;
}

export function sumTreasuryFees(rows: readonly TreasuryFeeRow[]): {
  feeStroops: string;
  treasurySharesStroops: string;
} {
  let fee = 0n;
  let shares = 0n;
  for (const row of rows) {
    fee += BigInt(row.fee);
    shares += BigInt(row.treasuryShares);
  }
  return {
    feeStroops: fee.toString(),
    treasurySharesStroops: shares.toString(),
  };
}

interface TreasuryPage extends TreasurySummary {
  /** Ledger of the last event of any type on the page, for range checks. */
  lastLedger: number | null;
}

async function readTreasuryPage(
  options: FetchTreasurySummaryOptions
): Promise<TreasuryPage> {
  const { contractId, network } = options;
  const pageSize = options.pageSize ?? VAULT_EVENTS_DEFAULT_PAGE_SIZE;
  const shareTokenId =
    options.shareTokenId ??
    (network.network === "futurenet"
      ? undefined
      : Object.values(VAULT_REGISTRY[network.network]).find(
          (entry) => entry?.vault === contractId
        )?.shareToken);
  if (!shareTokenId) {
    throw new Error(
      `No mUSDC contract is configured for vault ${contractId} on ${network.network}`
    );
  }

  const server = createPooledRpcServer(network, 12_000);
  const passphrase = passphraseFor(network);
  const treasury = String(
    await simulateView(server, contractId, passphrase, "get_treasury").catch(
      (err: unknown) => {
        // Vaults deployed before the performance fee have no treasury.
        if (
          err instanceof Error &&
          MISSING_FUNCTION_PATTERN.test(err.message)
        ) {
          throw new TreasuryUnavailableError(contractId);
        }
        throw err;
      }
    )
  );
  const balance = await simulateView(
    server,
    shareTokenId,
    passphrase,
    "balance",
    Address.fromString(treasury).toScVal()
  );

  let page;
  if (options.cursor !== undefined) {
    page = await getVaultEvents(network.rpcUrl, contractId, {
      cursor: options.cursor,
      pageSize,
    });
  } else {
    const latest = (await server.getLatestLedger()).sequence;
    const startLedger =
      options.startLedger ??
      Math.max(1, latest - TREASURY_DEFAULT_LOOKBACK_LEDGERS + 1);
    const endLedger =
      options.endLedger ??
      Math.min(latest, startLedger + VAULT_EVENTS_MAX_LEDGER_RANGE - 1);
    page = await getVaultEvents(network.rpcUrl, contractId, {
      startLedger,
      endLedger,
      pageSize,
    });
  }

  const events = toTreasuryFeeRows(page.events, treasury);
  return {
    treasury,
    treasuryShareBalance: toBigInt(balance).toString(),
    events,
    totals: sumTreasuryFees(events),
    // The RPC hands back a cursor even on the last page, so a short page is
    // the signal that the range is exhausted.
    ...(page.nextCursor && page.events.length >= pageSize
      ? { nextCursor: page.nextCursor }
      : {}),
    lastLedger: page.events[page.events.length - 1]?.ledgerSequence ?? null,
  };
}

/**
 * One page of the treasury fee ledger: the vault's current treasury and its
 * mUSDC balance, plus the `perf_fee` events in the requested range.
 */
export async function fetchTreasurySummary(
  options: FetchTreasurySummaryOptions
): Promise<TreasurySummary> {
  const { lastLedger: _lastLedger, ...summary } =
    await readTreasuryPage(options);
  return summary;
}

export interface CollectTreasuryFeesOptions {
  contractId: string;
  network: StellarNetwork;
  fromLedger: number;
  toLedger: number;
  shareTokenId?: string;
  pageSize?: number;
}

/**
 * Every fee row in an inclusive ledger range, split into windows the RPC
 * accepts and following cursors. Backs `scripts/treasury-report.ts`.
 */
export async function collectTreasuryFees(
  options: CollectTreasuryFeesOptions
): Promise<Omit<TreasurySummary, "nextCursor">> {
  const { fromLedger, toLedger, ...base } = options;
  if (
    !Number.isSafeInteger(fromLedger) ||
    !Number.isSafeInteger(toLedger) ||
    fromLedger < 1 ||
    toLedger < fromLedger
  ) {
    throw new RangeError("Invalid ledger range");
  }

  const rows = new Map<string, TreasuryFeeRow>();
  let treasury = "";
  let treasuryShareBalance = "0";
  let pastRange = false;
  for (
    let start = fromLedger;
    start <= toLedger && !pastRange;
    start += VAULT_EVENTS_MAX_LEDGER_RANGE
  ) {
    const end = Math.min(toLedger, start + VAULT_EVENTS_MAX_LEDGER_RANGE - 1);
    let cursor: string | undefined;
    do {
      const page = await readTreasuryPage({
        ...base,
        ...(cursor === undefined
          ? { startLedger: start, endLedger: end }
          : { cursor }),
      });
      ({ treasury, treasuryShareBalance } = page);
      for (const row of page.events) {
        if (row.ledger >= fromLedger && row.ledger <= toLedger) {
          rows.set(row.id, row);
        }
      }
      cursor = page.nextCursor;
      // Cursor pages are not bounded by the request's endLedger, so stop
      // once events pass the end of the range being collected.
      if (page.lastLedger !== null && page.lastLedger > toLedger) {
        pastRange = true;
        cursor = undefined;
      }
    } while (cursor !== undefined);
  }

  const events = [...rows.values()];
  return {
    treasury,
    treasuryShareBalance,
    events,
    totals: sumTreasuryFees(events),
  };
}
