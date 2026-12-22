export const TREASURY_CSV_COLUMNS = [
  "ledger",
  "tx_hash",
  "event_index",
  "caller",
  "treasury",
  "fee",
  "treasury_shares",
] as const;

export interface TreasuryCsvRow {
  ledger: number;
  txHash: string;
  eventIndex: number;
  caller: string;
  treasury: string;
  /** USDC stroops, kept as a string so the integer stays exact. */
  fee: string;
  /** mUSDC stroops, kept as a string so the integer stays exact. */
  treasuryShares: string;
}

// A cell that starts with one of these is evaluated as a formula by
// spreadsheet apps, and the finance worksheet is opened in one.
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

function csvCell(value: string | number): string {
  let text = String(value);
  if (FORMULA_PREFIX.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * The one CSV encoding of fee rows, used by both the admin panel's download
 * and `scripts/treasury-report.ts` so the two always print the same rows.
 */
export function treasuryFeesToCsv(rows: readonly TreasuryCsvRow[]): string {
  const lines = [TREASURY_CSV_COLUMNS.join(",")];
  for (const row of rows) {
    lines.push(
      [
        row.ledger,
        row.txHash,
        row.eventIndex,
        row.caller,
        row.treasury,
        row.fee,
        row.treasuryShares,
      ]
        .map(csvCell)
        .join(",")
    );
  }
  return `${lines.join("\n")}\n`;
}
