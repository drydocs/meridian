export type CliFormat = "json" | "table";

export interface RunCommandArgs {
  readonly command: "run";
  readonly scenarioPath: string;
  readonly historyPath?: string;
  readonly outPath?: string;
  readonly format: CliFormat;
}

export interface HelpCommandArgs {
  readonly command: "help";
}

export type CliArgs = RunCommandArgs | HelpCommandArgs;

export class CliArgsError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = "CliArgsError";
    this.field = field;
    Object.setPrototypeOf(this, CliArgsError.prototype);
  }
}

export const USAGE = [
  "Usage:",
  "  meridian-sim run <scenario.json> [--history <rows.json|csv>] [--out <result.json>] [--format json|table]",
  "",
  "Options:",
  "  --history <path>       Recorded historical price/rate rows (.json or .csv)",
  "  --out <path>           Write formatted output to a file instead of stdout",
  "  --format <json|table>  Output format (default: json)",
  "  -h, --help             Show this help message",
  "",
].join("\n");

function readOptionValue(
  argv: readonly string[],
  index: number,
  flag: string
): { value: string; nextIndex: number } {
  const token = argv[index]!;
  const eqIndex = token.indexOf("=");
  if (eqIndex !== -1) {
    const value = token.slice(eqIndex + 1);
    if (value.length === 0) {
      throw new CliArgsError(flag, `${flag} requires a value`);
    }
    return { value, nextIndex: index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("-")) {
    throw new CliArgsError(flag, `${flag} requires a value`);
  }
  return { value: next, nextIndex: index + 1 };
}

export function parseCliArgs(argv: readonly string[]): CliArgs {
  if (argv.length === 0 || argv.includes("-h") || argv.includes("--help")) {
    return { command: "help" };
  }

  const command = argv[0];
  if (command !== "run") {
    throw new CliArgsError(
      "command",
      `Unknown command '${command}'. Expected 'run'.`
    );
  }

  let scenarioPath: string | undefined;
  let historyPath: string | undefined;
  let outPath: string | undefined;
  let format: CliFormat = "json";

  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i]!;

    if (token === "--history" || token.startsWith("--history=")) {
      const parsed = readOptionValue(argv, i, "--history");
      historyPath = parsed.value;
      i = parsed.nextIndex;
      continue;
    }

    if (token === "--out" || token.startsWith("--out=")) {
      const parsed = readOptionValue(argv, i, "--out");
      outPath = parsed.value;
      i = parsed.nextIndex;
      continue;
    }

    if (token === "--format" || token.startsWith("--format=")) {
      const parsed = readOptionValue(argv, i, "--format");
      if (parsed.value !== "json" && parsed.value !== "table") {
        throw new CliArgsError(
          "--format",
          `Invalid --format '${parsed.value}'. Expected 'json' or 'table'.`
        );
      }
      format = parsed.value;
      i = parsed.nextIndex;
      continue;
    }

    if (token.startsWith("-")) {
      throw new CliArgsError(token, `Unknown option '${token}'.`);
    }

    if (scenarioPath === undefined) {
      scenarioPath = token;
      continue;
    }

    throw new CliArgsError(
      "args",
      `Unexpected positional argument '${token}'.`
    );
  }

  if (scenarioPath === undefined) {
    throw new CliArgsError("scenario", "Missing required <scenario.json> path.");
  }

  return {
    command: "run",
    scenarioPath,
    ...(historyPath !== undefined ? { historyPath } : {}),
    ...(outPath !== undefined ? { outPath } : {}),
    format,
  };
}
