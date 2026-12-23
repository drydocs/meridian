export type CsvCell = string | number | boolean | null | undefined;

const FORMULA_PREFIX = /^[=+\-@]/;

function serializeCell(cell: CsvCell): string {
  if (cell === null || cell === undefined) return "";
  let value = String(cell);
  if (typeof cell === "string" && FORMULA_PREFIX.test(value)) {
    value = `'${value}`;
  }
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Serializes a 2D array of rows into RFC 4180 CSV text, neutralizing string cells
 * starting with `=`, `+`, `-`, or `@` with a leading single quote to prevent
 * spreadsheet formula injection.
 */
export function toCsv(rows: readonly (readonly CsvCell[])[]): string {
  return rows.map((row) => row.map(serializeCell).join(",")).join("\n");
}
