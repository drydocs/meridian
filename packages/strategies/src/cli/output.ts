import { serializeSnapshots } from "../backtest";
import type {
  ScenarioExecutionError,
  ScenarioExecutionResult,
} from "../execute-scenario";

export const EXIT_CODES = {
  OK: 0,
  EXECUTION: 1,
  VALIDATION: 2,
  SOURCE: 3,
} as const;

export function exitCodeForError(error: ScenarioExecutionError): number {
  switch (error.kind) {
    case "validation":
    case "unknown-strategy":
    case "strategy-params":
      return EXIT_CODES.VALIDATION;
    case "source":
      return EXIT_CODES.SOURCE;
    case "execution":
      return EXIT_CODES.EXECUTION;
  }
}

export interface CliTotals {
  readonly initialCash: string;
  readonly finalValue: string;
  readonly strategyEquity: string;
  readonly pnl: string;
  readonly totalFees: string;
  readonly totalInterest: string;
  readonly totalFunding: string;
}

export interface CliJsonOutput {
  readonly strategy: string;
  readonly seed: string;
  readonly assets: readonly string[];
  readonly ticks: number;
  readonly totals: CliTotals;
  readonly snapshots: unknown[];
}

export function buildJsonPayload(
  execution: ScenarioExecutionResult
): CliJsonOutput {
  const { scenario, result } = execution;
  const pnl = result.finalValue.sub(result.initialCash);
  const snapshots = JSON.parse(serializeSnapshots(result.snapshots)) as unknown[];

  return {
    strategy: `${scenario.strategy.id}@${scenario.strategy.version}`,
    seed: scenario.seed,
    assets: [...scenario.assets],
    ticks: result.snapshots.length,
    totals: {
      initialCash: result.initialCash.toString(),
      finalValue: result.finalValue.toString(),
      strategyEquity: result.strategyEquity.toString(),
      pnl: pnl.toString(),
      totalFees: result.totalFees.toString(),
      totalInterest: result.totalInterest.toString(),
      totalFunding: result.totalFunding.toString(),
    },
    snapshots,
  };
}

export function formatJsonOutput(execution: ScenarioExecutionResult): string {
  return `${JSON.stringify(buildJsonPayload(execution), null, 2)}\n`;
}

function padCell(value: string, width: number, rightAlign = false): string {
  return rightAlign ? value.padStart(width, " ") : value.padEnd(width, " ");
}

export function formatTableOutput(execution: ScenarioExecutionResult): string {
  const { scenario, result } = execution;
  const pnl = result.finalValue.sub(result.initialCash);

  const summaryLines = [
    `Strategy:        ${scenario.strategy.id}@${scenario.strategy.version}`,
    `Seed:            ${scenario.seed}`,
    `Assets:          ${scenario.assets.join(", ")}`,
    `Ticks:           ${result.snapshots.length}`,
    `Initial Cash:    ${result.initialCash.toString()}`,
    `Final Value:     ${result.finalValue.toString()}`,
    `Strategy Equity: ${result.strategyEquity.toString()}`,
    `PnL:             ${pnl.toString()}`,
    `Total Fees:      ${result.totalFees.toString()}`,
    `Total Interest:  ${result.totalInterest.toString()}`,
    `Total Funding:   ${result.totalFunding.toString()}`,
  ];

  const headers = ["Tick", "Timestamp", "Cash", "Value"] as const;
  const rows = result.snapshots.map((snapshot) => [
    String(snapshot.index),
    new Date(snapshot.timestamp).toISOString(),
    snapshot.cash.toString(),
    snapshot.value.toString(),
  ]);

  const widths = headers.map((header, col) =>
    Math.max(header.length, ...rows.map((row) => row[col]!.length))
  );

  const renderRow = (cells: readonly string[]): string =>
    cells
      .map((cell, col) => padCell(cell, widths[col]!, col !== 1))
      .join("  ");

  const separator = widths.map((w) => "-".repeat(w)).join("  ");

  return [
    ...summaryLines,
    "",
    renderRow(headers),
    separator,
    ...rows.map(renderRow),
    "",
  ].join("\n");
}

export function formatErrorOutput(error: ScenarioExecutionError): string {
  const lines: string[] = [`Error [${error.kind}]: ${error.message}`];

  switch (error.kind) {
    case "validation": {
      const entries = Object.entries(error.fields).sort(([a], [b]) =>
        a.localeCompare(b)
      );
      for (const [field, message] of entries) {
        lines.push(`  field ${field}: ${message}`);
      }
      break;
    }
    case "unknown-strategy": {
      lines.push(`  strategyId: ${error.strategyId}`);
      lines.push(`  strategyVersion: ${error.strategyVersion}`);
      lines.push(`  available: ${error.available.join(", ")}`);
      break;
    }
    case "strategy-params": {
      lines.push(`  param: ${error.param}`);
      break;
    }
    case "source": {
      lines.push(`  asset: ${error.asset}`);
      lines.push(`  source: ${error.source}`);
      break;
    }
    case "execution":
      break;
  }

  return `${lines.join("\n")}\n`;
}
