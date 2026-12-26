#!/usr/bin/env node

import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { executeScenario } from "../execute-scenario";
import type { ScenarioExecutionError } from "../execute-scenario";
import {
  HistoricalLoadError,
  loadHistoricalSeries,
} from "../historical-loader";
import type {
  HistoricalInput,
  HistoricalRow,
  StreamKind,
} from "../historical-loader";
import {
  ScenarioValidationError,
  durationToMilliseconds,
  parseScenario,
} from "../scenario";
import type { Scenario } from "../scenario";
import { CliArgsError, USAGE, parseCliArgs } from "./args";
import {
  EXIT_CODES,
  exitCodeForError,
  formatErrorOutput,
  formatJsonOutput,
  formatTableOutput,
} from "./output";

export interface CliIo {
  readonly stdout: { write(chunk: string): unknown };
  readonly stderr: { write(chunk: string): unknown };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validationErrorFromScenario(
  error: ScenarioValidationError
): ScenarioExecutionError {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const field = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    fields[field] ??= `${field}: ${issue.message}`;
  }
  return { kind: "validation", message: error.message, fields };
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export function parseHistoryCsv(content: string): HistoricalRow[] {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    throw new HistoricalLoadError("malformed-input", "CSV history file is empty");
  }

  const header = parseCsvLine(lines[0]!).map((h) => h.toLowerCase());
  const assetIdx = header.indexOf("asset");
  const timestampIdx = header.indexOf("timestamp");
  const priceIdx = header.indexOf("price");
  const rateIdx = header.indexOf("rate");
  const kindIdx = header.indexOf("kind");

  if (assetIdx === -1 || timestampIdx === -1) {
    throw new HistoricalLoadError(
      "malformed-input",
      "CSV history header must include 'asset' and 'timestamp' columns"
    );
  }

  const rows: HistoricalRow[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cells = parseCsvLine(lines[i]!);
    const asset = cells[assetIdx] ?? "";
    const timestamp = cells[timestampIdx] ?? "";
    const price = priceIdx !== -1 ? cells[priceIdx] : undefined;
    const rate = rateIdx !== -1 ? cells[rateIdx] : undefined;
    const kind = kindIdx !== -1 ? cells[kindIdx] : undefined;

    const row: HistoricalRow = {
      asset,
      timestamp,
      ...(price !== undefined && price !== "" ? { price } : {}),
      ...(rate !== undefined && rate !== "" ? { rate } : {}),
      ...(kind !== undefined && kind !== "" ? { kind: kind as StreamKind } : {}),
    };
    rows.push(row);
  }

  return rows;
}

function loadHistoryInput(
  filePath: string,
  intervalMs: number
): HistoricalInput {
  const resolved = resolve(filePath);
  const raw = readFileSync(resolved, "utf8");
  const ext = extname(resolved).toLowerCase();
  const input: HistoricalInput =
    ext === ".csv"
      ? parseHistoryCsv(raw)
      : (JSON.parse(raw) as HistoricalInput);

  loadHistoricalSeries(input, {
    intervalMs,
    onOutOfOrder: "sort",
    onDuplicate: "last",
  });

  return input;
}

export async function runCli(
  argv: readonly string[],
  io: CliIo = { stdout: process.stdout, stderr: process.stderr }
): Promise<number> {
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    if (error instanceof CliArgsError) {
      io.stderr.write(
        formatErrorOutput({
          kind: "validation",
          message: error.message,
          fields: { [error.field]: error.message },
        })
      );
      return EXIT_CODES.VALIDATION;
    }
    io.stderr.write(
      formatErrorOutput({ kind: "execution", message: errorMessage(error) })
    );
    return EXIT_CODES.EXECUTION;
  }

  if (args.command === "help") {
    io.stdout.write(USAGE);
    return EXIT_CODES.OK;
  }

  let rawScenarioText: string;
  try {
    rawScenarioText = readFileSync(resolve(args.scenarioPath), "utf8");
  } catch (error) {
    io.stderr.write(
      formatErrorOutput({
        kind: "execution",
        message: `Failed to read scenario file '${args.scenarioPath}': ${errorMessage(error)}`,
      })
    );
    return EXIT_CODES.EXECUTION;
  }

  let rawScenario: unknown;
  try {
    rawScenario = JSON.parse(rawScenarioText);
  } catch (error) {
    const message = `Invalid JSON in scenario file '${args.scenarioPath}': ${errorMessage(error)}`;
    io.stderr.write(
      formatErrorOutput({
        kind: "validation",
        message,
        fields: { scenario: message },
      })
    );
    return EXIT_CODES.VALIDATION;
  }

  let scenario: Scenario;
  try {
    scenario = parseScenario(rawScenario);
  } catch (error) {
    if (error instanceof ScenarioValidationError) {
      io.stderr.write(formatErrorOutput(validationErrorFromScenario(error)));
      return EXIT_CODES.VALIDATION;
    }
    io.stderr.write(
      formatErrorOutput({ kind: "execution", message: errorMessage(error) })
    );
    return EXIT_CODES.EXECUTION;
  }

  let historicalData: HistoricalInput | undefined;
  if (args.historyPath !== undefined) {
    try {
      const intervalMs = durationToMilliseconds(scenario.window.step);
      historicalData = loadHistoryInput(args.historyPath, intervalMs);
    } catch (error) {
      io.stderr.write(
        formatErrorOutput({
          kind: "source",
          message: `Failed to load history file '${args.historyPath}': ${errorMessage(error)}`,
          asset: scenario.assets[0] ?? "unknown",
          source: scenario.source.price,
        })
      );
      return EXIT_CODES.SOURCE;
    }
  }

  const outcome = await executeScenario(scenario, {
    ...(historicalData !== undefined ? { historicalData } : {}),
    defiLlamaPools: [],
  });

  if (!outcome.ok) {
    io.stderr.write(formatErrorOutput(outcome.error));
    return exitCodeForError(outcome.error);
  }

  const rendered =
    args.format === "table"
      ? formatTableOutput(outcome.value)
      : formatJsonOutput(outcome.value);

  if (args.outPath !== undefined) {
    try {
      const outResolved = resolve(args.outPath);
      mkdirSync(dirname(outResolved), { recursive: true });
      writeFileSync(outResolved, rendered, "utf8");
    } catch (error) {
      io.stderr.write(
        formatErrorOutput({
          kind: "execution",
          message: `Failed to write output file '${args.outPath}': ${errorMessage(error)}`,
        })
      );
      return EXIT_CODES.EXECUTION;
    }
  } else {
    io.stdout.write(rendered);
  }

  return EXIT_CODES.OK;
}

function isDirectEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return (
      realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry)
    );
  } catch {
    return false;
  }
}

if (isDirectEntry()) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
