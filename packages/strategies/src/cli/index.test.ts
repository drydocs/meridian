import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXIT_CODES, exitCodeForError } from "./output";
import { runCli } from "./index";

const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const BUILT_CLI = resolve(PACKAGE_ROOT, "dist/cli/index.js");
const EXAMPLE_SCENARIO = resolve(
  PACKAGE_ROOT,
  "examples/buy-and-hold.scenario.json"
);
const EXAMPLE_HISTORY = resolve(PACKAGE_ROOT, "examples/usdc-history.json");

function createCaptureIo() {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdout: {
        write(chunk: string) {
          stdout += chunk;
        },
      },
      stderr: {
        write(chunk: string) {
          stderr += chunk;
        },
      },
    },
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
  };
}

describe("meridian-sim CLI", () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), "meridian-sim-test-"));
    if (!existsSync(BUILT_CLI)) {
      execFileSync("pnpm", ["build"], {
        cwd: PACKAGE_ROOT,
        shell: true,
        stdio: "pipe",
      });
    }
  });

  afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("maps every ScenarioExecutionError kind to its exit code", () => {
    expect(
      exitCodeForError({
        kind: "validation",
        message: "bad",
        fields: { "window.end": "window.end: invalid" },
      })
    ).toBe(EXIT_CODES.VALIDATION);
    expect(
      exitCodeForError({
        kind: "unknown-strategy",
        message: "unknown",
        strategyId: "foo",
        strategyVersion: "1.0.0",
        available: ["buy-and-hold@1.0.0"],
      })
    ).toBe(EXIT_CODES.VALIDATION);
    expect(
      exitCodeForError({
        kind: "strategy-params",
        message: "bad param",
        param: "asset",
      })
    ).toBe(EXIT_CODES.VALIDATION);
    expect(
      exitCodeForError({
        kind: "source",
        message: "missing",
        asset: "USDC",
        source: "horizon",
      })
    ).toBe(EXIT_CODES.SOURCE);
    expect(
      exitCodeForError({
        kind: "execution",
        message: "boom",
      })
    ).toBe(EXIT_CODES.EXECUTION);
  });

  it("produces byte-identical JSON output across repeated runs of the example scenario", async () => {
    const first = createCaptureIo();
    const second = createCaptureIo();

    const code1 = await runCli(
      ["run", EXAMPLE_SCENARIO, "--history", EXAMPLE_HISTORY],
      first.io
    );
    const code2 = await runCli(
      ["run", EXAMPLE_SCENARIO, "--history", EXAMPLE_HISTORY],
      second.io
    );

    expect(code1).toBe(EXIT_CODES.OK);
    expect(code2).toBe(EXIT_CODES.OK);
    expect(first.stderr).toBe("");
    expect(second.stderr).toBe("");
    expect(first.stdout).toBe(second.stdout);

    const parsed = JSON.parse(first.stdout) as {
      strategy: string;
      totals: Record<string, string>;
      snapshots: unknown[];
    };
    expect(parsed.strategy).toBe("buy-and-hold@1.0.0");
    expect(parsed.snapshots).toHaveLength(5);
    expect(Object.keys(parsed)).toEqual([
      "strategy",
      "seed",
      "assets",
      "ticks",
      "totals",
      "snapshots",
    ]);
  });

  it("supports CSV history, --format table, and --out", async () => {
    const csvPath = join(tempDir, "history.csv");
    writeFileSync(
      csvPath,
      [
        "asset,timestamp,price,rate,kind",
        "USDC,2023-11-14T22:00:00.000Z,1.0000000,,price",
        "USDC,2023-11-14T23:00:00.000Z,1.0002000,,price",
        "USDC,2023-11-15T00:00:00.000Z,1.0005000,,price",
        "USDC,2023-11-15T01:00:00.000Z,1.0003000,,price",
        "USDC,2023-11-15T02:00:00.000Z,1.0008000,,price",
        "blend,2023-11-14T22:00:00.000Z,,0.0525000,rate",
        "blend,2023-11-14T23:00:00.000Z,,0.0525000,rate",
        "blend,2023-11-15T00:00:00.000Z,,0.0525000,rate",
        "blend,2023-11-15T01:00:00.000Z,,0.0525000,rate",
        "blend,2023-11-15T02:00:00.000Z,,0.0525000,rate",
      ].join("\n"),
      "utf8"
    );

    const outPath = join(tempDir, "nested/result.txt");
    const capture = createCaptureIo();
    const code = await runCli(
      [
        "run",
        EXAMPLE_SCENARIO,
        "--history",
        csvPath,
        "--format",
        "table",
        "--out",
        outPath,
      ],
      capture.io
    );

    expect(code).toBe(EXIT_CODES.OK);
    expect(capture.stdout).toBe("");
    expect(capture.stderr).toBe("");
    const written = readFileSync(outPath, "utf8");
    expect(written).toContain("Strategy:        buy-and-hold@1.0.0");
    expect(written).toContain("Tick");
  });

  it("exits with 3 and prints the coverage message when history does not cover the window", async () => {
    const shortHistoryPath = join(tempDir, "short-history.json");
    writeFileSync(
      shortHistoryPath,
      JSON.stringify([
        {
          asset: "USDC",
          timestamp: "2023-11-14T22:00:00.000Z",
          price: "1.0000000",
        },
        {
          asset: "USDC",
          timestamp: "2023-11-14T23:00:00.000Z",
          price: "1.0002000",
        },
        {
          asset: "blend",
          timestamp: "2023-11-14T22:00:00.000Z",
          rate: "0.0525000",
        },
        {
          asset: "blend",
          timestamp: "2023-11-14T23:00:00.000Z",
          rate: "0.0525000",
        },
      ]),
      "utf8"
    );

    const capture = createCaptureIo();
    const code = await runCli(
      ["run", EXAMPLE_SCENARIO, "--history", shortHistoryPath],
      capture.io
    );

    expect(code).toBe(EXIT_CODES.SOURCE);
    expect(capture.stderr).toContain("Error [source]:");
    expect(capture.stderr).toContain("does not fully span scenario window");
  });

  it("exits with 2 for validation, unknown-strategy, and strategy-params errors", async () => {
    const badSchemaPath = join(tempDir, "bad-schema.json");
    writeFileSync(badSchemaPath, JSON.stringify({ schemaVersion: 2 }), "utf8");
    const badSchema = createCaptureIo();
    expect(await runCli(["run", badSchemaPath], badSchema.io)).toBe(
      EXIT_CODES.VALIDATION
    );
    expect(badSchema.stderr).toContain("Error [validation]:");

    const unknownStrategyPath = join(tempDir, "unknown-strategy.json");
    const base = JSON.parse(readFileSync(EXAMPLE_SCENARIO, "utf8")) as Record<
      string,
      unknown
    >;
    writeFileSync(
      unknownStrategyPath,
      JSON.stringify({
        ...base,
        strategy: { id: "does-not-exist", version: "1.0.0", params: {} },
      }),
      "utf8"
    );
    const unknown = createCaptureIo();
    expect(
      await runCli(
        ["run", unknownStrategyPath, "--history", EXAMPLE_HISTORY],
        unknown.io
      )
    ).toBe(EXIT_CODES.VALIDATION);
    expect(unknown.stderr).toContain("Error [unknown-strategy]:");

    const badParamsPath = join(tempDir, "bad-params.json");
    writeFileSync(
      badParamsPath,
      JSON.stringify({
        ...base,
        strategy: {
          id: "buy-and-hold",
          version: "1.0.0",
          params: { asset: "USDC", unexpected: "1" },
        },
      }),
      "utf8"
    );
    const badParams = createCaptureIo();
    expect(
      await runCli(
        ["run", badParamsPath, "--history", EXAMPLE_HISTORY],
        badParams.io
      )
    ).toBe(EXIT_CODES.VALIDATION);
    expect(badParams.stderr).toContain("Error [strategy-params]:");
  });

  it("exits with 1 when the scenario file cannot be read", async () => {
    const capture = createCaptureIo();
    const code = await runCli(
      ["run", join(tempDir, "missing-scenario.json")],
      capture.io
    );
    expect(code).toBe(EXIT_CODES.EXECUTION);
    expect(capture.stderr).toContain("Error [execution]:");
  });

  it("spawns the built entry point and returns byte-identical output", () => {
    const run1 = spawnSync(
      process.execPath,
      [BUILT_CLI, "run", EXAMPLE_SCENARIO, "--history", EXAMPLE_HISTORY],
      { encoding: "utf8" }
    );
    const run2 = spawnSync(
      process.execPath,
      [BUILT_CLI, "run", EXAMPLE_SCENARIO, "--history", EXAMPLE_HISTORY],
      { encoding: "utf8" }
    );

    expect(run1.status).toBe(EXIT_CODES.OK);
    expect(run2.status).toBe(EXIT_CODES.OK);
    expect(run1.stderr).toBe("");
    expect(run1.stdout).toBe(run2.stdout);
    expect(JSON.parse(run1.stdout)).toMatchObject({
      strategy: "buy-and-hold@1.0.0",
      ticks: 5,
    });
  });
});
