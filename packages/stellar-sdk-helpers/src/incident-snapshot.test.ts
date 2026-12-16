import { afterEach, describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rpc, xdr } from "@stellar/stellar-sdk";
import type { RpcAdminAction } from "./admin-history";
import {
  buildTimelineMarkdown,
  collectIncidentSnapshot,
  createVaultViewReader,
  fetchKeeperHealth,
  IncidentSnapshotUsageError,
  loadDeployedContractsEntry,
  parseIncidentSnapshotArgs,
  writeIncidentSnapshotBundle,
  type IncidentSnapshotArgs,
  type IncidentSnapshotDeps,
} from "./incident-snapshot";
import type { VaultEvent } from "./vault-events";

const VAULT = "CAIQBVLBIUWQGE6DQUHDMZ2QWI7QP6KTCN7GP2BIZ6JZC4ES47JO4SSM";
const OTHER_VAULT = "CBRAD5MD7CCXNXRLRGTRKG4NNZKR3N643VUEBNJGWB2L6KLZDLFWMXHQ";
const FAKE_SECRET = "SFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE";
const FAKE_TIMEOUT = "987654";
const FAKE_WEBHOOK = "https://hooks.example.test/T000/B000/xyz";

const ENV: Record<string, string | undefined> = {
  MERIDIAN_KEEPER_SECRET_KEY: FAKE_SECRET,
  MERIDIAN_KEEPER_RPC_TIMEOUT_MS: FAKE_TIMEOUT,
  MERIDIAN_ALERT_WEBHOOK_URL: FAKE_WEBHOOK,
  PATH: "/usr/bin",
  HOME: "/home/operator",
};

const ARGS: IncidentSnapshotArgs = {
  network: "testnet",
  vault: VAULT,
  fromLedger: 100,
  toLedger: 200,
  apiBaseUrl: "https://api.example.test",
};

const ADMIN_ACTIONS: RpcAdminAction[] = [
  {
    action: "paused",
    ledgerSequence: 102,
    txHash: "aa".repeat(32),
    payload: { paused: true },
  },
  {
    action: "adapter",
    ledgerSequence: 100,
    txHash: "bb".repeat(32),
    payload: { newAdapter: OTHER_VAULT },
  },
];

const VAULT_EVENTS: VaultEvent[] = [
  {
    id: "0001-0",
    ledgerSequence: 101,
    transactionHash: "cc".repeat(32),
    type: "deposit",
    caller: OTHER_VAULT,
    amount: "1000",
    adapterSharesCredited: "900",
    sharesMinted: "800",
  },
  {
    id: "0002-0",
    ledgerSequence: 103,
    transactionHash: "dd".repeat(32),
    type: "paused",
    paused: false,
  },
];

function makeDeps(
  overrides: Partial<IncidentSnapshotDeps> = {}
): IncidentSnapshotDeps {
  return {
    network: {
      network: "testnet",
      rpcUrl: "https://rpc.example.test",
      passphrase: "Test SDF Network ; September 2015",
    },
    getRpcAdminHistory: async () => ({ actions: ADMIN_ACTIONS }),
    getVaultEvents: async () => ({ events: VAULT_EVENTS }),
    readVaultView: async (method) =>
      method === "get_admin" ? OTHER_VAULT : 42n,
    fetchKeeperHealth: async () => ({
      httpStatus: 200,
      body: { status: "ok", keepers: [] },
    }),
    loadDeployedContracts: () => ({ vault: { address: VAULT } }),
    env: ENV,
    now: () => new Date("2026-12-15T10:20:30.000Z"),
    ...overrides,
  };
}

async function collect(
  overrides: Partial<IncidentSnapshotDeps> = {}
): Promise<Awaited<ReturnType<typeof collectIncidentSnapshot>>> {
  return collectIncidentSnapshot({ args: ARGS, deps: makeDeps(overrides) });
}

function allFileContent(files: Record<string, string>): string {
  return Object.values(files).join("\n");
}

describe("parseIncidentSnapshotArgs", () => {
  it("parses every required flag", () => {
    const parsed = parseIncidentSnapshotArgs([
      "--network",
      "testnet",
      "--vault",
      VAULT,
      "--from-ledger",
      "100",
      "--to-ledger",
      "200",
      "--api-base-url",
      "https://api.example.test",
    ]);
    expect(parsed.help).toBe(false);
    expect(parsed.args).toEqual(ARGS);
  });

  it("accepts the --flag=value form", () => {
    const parsed = parseIncidentSnapshotArgs([
      "--network=mainnet",
      `--vault=${VAULT}`,
      "--from-ledger=100",
      "--to-ledger=100",
      "--api-base-url=http://localhost:3000",
    ]);
    expect(parsed.args?.network).toBe("mainnet");
  });

  it("rejects a missing required flag with exit code 2", () => {
    const run = () =>
      parseIncidentSnapshotArgs([
        "--network",
        "testnet",
        "--vault",
        VAULT,
        "--from-ledger",
        "100",
        "--to-ledger",
        "200",
      ]);
    expect(run).toThrow(IncidentSnapshotUsageError);
    try {
      run();
    } catch (err) {
      expect(err).toBeInstanceOf(IncidentSnapshotUsageError);
      expect((err as IncidentSnapshotUsageError).exitCode).toBe(2);
      expect((err as Error).message).toContain("--api-base-url");
    }
  });

  it.each([
    [
      "an invalid network",
      [
        "--network",
        "futurenet",
        "--vault",
        VAULT,
        "--from-ledger",
        "1",
        "--to-ledger",
        "2",
        "--api-base-url",
        "https://a.test",
      ],
    ],
    [
      "an invalid vault id",
      [
        "--network",
        "testnet",
        "--vault",
        "not-a-contract",
        "--from-ledger",
        "1",
        "--to-ledger",
        "2",
        "--api-base-url",
        "https://a.test",
      ],
    ],
    [
      "an inverted ledger range",
      [
        "--network",
        "testnet",
        "--vault",
        VAULT,
        "--from-ledger",
        "9",
        "--to-ledger",
        "2",
        "--api-base-url",
        "https://a.test",
      ],
    ],
    [
      "an unknown flag",
      [
        "--network",
        "testnet",
        "--vault",
        VAULT,
        "--from-ledger",
        "1",
        "--to-ledger",
        "2",
        "--api-base-url",
        "https://a.test",
        "--json",
      ],
    ],
  ])("rejects %s with exit code 2", (_label, argv) => {
    expect(() => parseIncidentSnapshotArgs(argv)).toThrow(
      IncidentSnapshotUsageError
    );
  });

  it("returns help for --help", () => {
    expect(parseIncidentSnapshotArgs(["--help"])).toEqual({ help: true });
  });
});

describe("collectIncidentSnapshot", () => {
  it("writes one file per source plus the manifest and timeline", async () => {
    const bundle = await collect();
    expect(bundle.directoryName).toBe(`testnet-${VAULT}-2026-12-15T10-20-30Z`);
    expect(Object.keys(bundle.files).sort()).toEqual(
      [
        "admin-actions.json",
        "deployed-contracts.json",
        "keeper-health.json",
        "snapshot.json",
        "timeline.md",
        "vault-events.json",
        "vault-views.json",
      ].sort()
    );

    const root = mkdtempSync(join(tmpdir(), "incident-snapshot-"));
    try {
      const directory = writeIncidentSnapshotBundle(root, bundle);
      expect(dirname(directory)).toBe(root);
      expect(existsSync(join(directory, "snapshot.json"))).toBe(true);
      expect(readdirSync(directory).sort()).toEqual(
        Object.keys(bundle.files).sort()
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("records the manifest and source summaries", async () => {
    const bundle = await collect();
    const manifest = JSON.parse(bundle.files["snapshot.json"] ?? "");
    expect(manifest.network).toBe("testnet");
    expect(manifest.vault).toBe(VAULT);
    expect(manifest.ledgerRange).toEqual({ from: 100, to: 200 });
    expect(manifest.errors).toEqual([]);
    expect(manifest.sources.adminHistory).toMatchObject({
      status: "ok",
      count: 2,
    });
    expect(manifest.sources.vaultEvents).toMatchObject({
      status: "ok",
      count: 2,
    });
    expect(manifest.sources.vaultViews.status).toBe("ok");
    expect(manifest.sources.keeperHealth).toMatchObject({
      status: "ok",
      httpStatus: 200,
    });
    expect(bundle.exitCode).toBe(0);
  });

  it("records only the names of set MERIDIAN_ variables", async () => {
    const bundle = await collect();
    const manifest = JSON.parse(bundle.files["snapshot.json"] ?? "");
    expect(manifest.environment.meridianVariablesSet).toEqual([
      "MERIDIAN_ALERT_WEBHOOK_URL",
      "MERIDIAN_KEEPER_RPC_TIMEOUT_MS",
      "MERIDIAN_KEEPER_SECRET_KEY",
    ]);
    expect(manifest.environment.meridianVariablesSet).not.toContain("PATH");
  });

  it("leaks no environment values into any file", async () => {
    const bundle = await collect();
    const content = allFileContent(bundle.files);
    expect(content).not.toContain(FAKE_SECRET);
    expect(content).not.toContain(FAKE_TIMEOUT);
    expect(content).not.toContain("hooks.example.test");
  });

  it("redacts an environment value echoed back by a failing source", async () => {
    const bundle = await collect({
      fetchKeeperHealth: async () => {
        throw new Error(`upstream rejected key ${FAKE_SECRET}`);
      },
    });
    expect(allFileContent(bundle.files)).not.toContain(FAKE_SECRET);
    expect(bundle.exitCode).toBe(1);
  });

  it("keeps collecting other sources when one fails, and exits 1", async () => {
    const bundle = await collect({
      fetchKeeperHealth: async () => {
        throw new Error("keeper health unreachable");
      },
      readVaultView: async (method) => {
        if (method === "get_config") throw new Error("simulation failed");
        return 1n;
      },
    });

    expect(bundle.exitCode).toBe(1);
    const failed = bundle.errors.map((error) => error.source);
    expect(failed).toContain("keeperHealth");
    expect(failed).toContain("vaultViews.get_config");

    for (const file of [
      "admin-actions.json",
      "vault-events.json",
      "vault-views.json",
      "deployed-contracts.json",
      "timeline.md",
      "snapshot.json",
    ]) {
      expect(bundle.files[file], file).toBeDefined();
    }

    const manifest = JSON.parse(bundle.files["snapshot.json"] ?? "");
    expect(manifest.sources.keeperHealth.status).toBe("error");
    expect(manifest.sources.vaultViews.status).toBe("partial");
    const views = JSON.parse(bundle.files["vault-views.json"] ?? "");
    expect(views.get_admin.status).toBe("ok");
    expect(views.get_config).toMatchObject({
      status: "error",
      message: "simulation failed",
    });
  });

  it("treats a non-2xx keeper health response as a failed source", async () => {
    const bundle = await collect({
      fetchKeeperHealth: async () => ({
        httpStatus: 503,
        body: { error: "down" },
      }),
    });
    expect(bundle.exitCode).toBe(1);
    expect(bundle.errors).toEqual([
      {
        source: "keeperHealth",
        message: "GET /api/v1/keepers/health returned HTTP 503",
      },
    ]);
  });
});

describe("buildTimelineMarkdown", () => {
  it("merges admin actions and vault events in ascending ledger order with tx hashes", () => {
    const markdown = buildTimelineMarkdown({
      args: ARGS,
      generatedAt: new Date("2026-12-15T10:20:30.000Z"),
      adminActions: ADMIN_ACTIONS,
      vaultEvents: VAULT_EVENTS,
    });
    const entries = markdown
      .split("\n")
      .filter((line) => line.startsWith("- "));
    expect(entries).toHaveLength(4);
    const ledgers = entries.map((line) => Number(/- (\d+) \|/.exec(line)?.[1]));
    expect(ledgers).toEqual([100, 101, 102, 103]);
    for (const hash of ["bb", "cc", "aa", "dd"]) {
      expect(markdown).toContain(hash.repeat(32));
    }
    expect(entries[0]).toContain("| admin | adapter |");
    expect(entries[1]).toContain("| vault | deposit |");
  });

  it("notes an empty range instead of writing event lines", () => {
    const markdown = buildTimelineMarkdown({
      args: ARGS,
      generatedAt: new Date("2026-12-15T10:20:30.000Z"),
      adminActions: [],
      vaultEvents: [],
    });
    expect(markdown).toContain("No admin actions or vault events");
    expect(markdown.split("\n").some((line) => line.startsWith("- "))).toBe(
      false
    );
  });
});

describe("incident-snapshot CLI import graph", () => {
  const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
  const entry = resolve(repoRoot, "scripts/incident-snapshot.ts");

  function relativeImports(file: string): string[] {
    const source = readFileSync(file, "utf8");
    const specifiers: string[] = [];
    const pattern = /(?:from\s+|import\s*\()\s*["']([^"']+)["']/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source)) !== null) {
      const specifier = match[1];
      if (specifier?.startsWith(".")) specifiers.push(specifier);
    }
    return specifiers;
  }

  function resolveTs(from: string, specifier: string): string | null {
    const base = resolve(dirname(from), specifier);
    for (const candidate of [
      `${base}.ts`,
      `${base}.tsx`,
      join(base, "index.ts"),
    ]) {
      if (existsSync(candidate)) return candidate;
    }
    return null;
  }

  function importGraph(start: string): string[] {
    const seen = new Set<string>();
    const queue = [start];
    while (queue.length > 0) {
      const file = queue.shift() as string;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const specifier of relativeImports(file)) {
        const resolved = resolveTs(file, specifier);
        if (resolved) queue.push(resolved);
      }
    }
    return [...seen];
  }

  it("contains no signing or submission helper", () => {
    expect(existsSync(entry)).toBe(true);
    const graph = importGraph(entry);
    expect(graph.some((file) => file.endsWith("incident-snapshot.ts"))).toBe(
      true
    );

    const forbiddenModules = new Set(["tx.ts", "keeper-tx.ts"]);
    const forbiddenSource =
      /\bsendTransaction\b|\bsubmitTx\b|Keypair\.fromSecret/;

    for (const file of graph) {
      const name = file.split(/[\\/]/).pop() ?? "";
      expect(forbiddenModules.has(name), `${name} is in the import graph`).toBe(
        false
      );
      expect(
        forbiddenSource.test(readFileSync(file, "utf8")),
        `${name} references a signing or submission helper`
      ).toBe(false);
    }
  });
});

describe("parseIncidentSnapshotArgs edge cases", () => {
  const base = [
    "--network",
    "testnet",
    "--vault",
    VAULT,
    "--from-ledger",
    "1",
    "--to-ledger",
    "2",
    "--api-base-url",
    "https://a.test",
  ];

  function withValue(flag: string, value: string): string[] {
    const argv = [...base];
    argv[argv.indexOf(flag) + 1] = value;
    return argv;
  }

  it.each([
    ["zero", "0"],
    ["a non-numeric value", "abc"],
    ["an unsafe integer", "9007199254740993"],
  ])("rejects %s as a ledger", (_label, value) => {
    expect(() =>
      parseIncidentSnapshotArgs(withValue("--from-ledger", value))
    ).toThrow(IncidentSnapshotUsageError);
  });

  it("rejects a malformed api base URL", () => {
    expect(() =>
      parseIncidentSnapshotArgs(withValue("--api-base-url", "not-a-url"))
    ).toThrow(/expected an http\(s\) URL/);
  });

  it("rejects a non-http api base URL", () => {
    expect(() =>
      parseIncidentSnapshotArgs(withValue("--api-base-url", "ftp://a.test"))
    ).toThrow(/expected an http\(s\) URL/);
  });

  it("rejects a flag without a value", () => {
    expect(() => parseIncidentSnapshotArgs([...base, "--vault"])).toThrow(
      /Missing value for --vault/
    );
  });

  it("rejects a value that looks like another flag", () => {
    expect(() =>
      parseIncidentSnapshotArgs(["--vault", "--network", ...base.slice(2)])
    ).toThrow(/Missing value for --vault/);
  });

  it("rejects a positional argument", () => {
    expect(() => parseIncidentSnapshotArgs(["extra", ...base])).toThrow(
      /Unknown argument: extra/
    );
  });
});

describe("fetchKeeperHealth", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("requests /api/v1/keepers/health under the base URL and parses JSON", async () => {
    const requested: string[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      requested.push(url.toString());
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    });

    const health = await fetchKeeperHealth("https://api.example.test/");
    expect(requested).toEqual([
      "https://api.example.test/api/v1/keepers/health",
    ]);
    expect(health).toEqual({ httpStatus: 200, body: { status: "ok" } });
  });

  it("keeps a non-JSON body as raw text", async () => {
    vi.stubGlobal(
      "fetch",
      async () => new Response("<html>bad gateway</html>", { status: 502 })
    );
    const health = await fetchKeeperHealth("https://api.example.test");
    expect(health.httpStatus).toBe(502);
    expect(health.body).toBe("<html>bad gateway</html>");
  });

  it("returns a null body for an empty response", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
    const health = await fetchKeeperHealth("https://api.example.test");
    expect(health).toEqual({ httpStatus: 204, body: null });
  });
});

describe("loadDeployedContractsEntry", () => {
  it("reads the network entry from an explicit file", () => {
    const root = mkdtempSync(join(tmpdir(), "deployed-contracts-"));
    try {
      const file = join(root, "deployed-contracts.json");
      writeFileSync(
        file,
        JSON.stringify({
          contracts: { testnet: { vault: { address: VAULT } }, mainnet: {} },
        })
      );
      expect(loadDeployedContractsEntry("testnet", file)).toEqual({
        vault: { address: VAULT },
      });
      expect(() => loadDeployedContractsEntry("futurenet", file)).toThrow(
        /no entry for "futurenet"/
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("defaults to the repo's packages/shared/deployed-contracts.json", () => {
    const entry = loadDeployedContractsEntry("testnet") as {
      vault?: { address?: string };
    };
    expect(entry.vault?.address).toBe(VAULT);
  });
});

describe("createVaultViewReader", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const options = {
    rpcUrl: "https://rpc.example.test",
    vault: VAULT,
    networkPassphrase: "Test SDF Network ; September 2015",
    timeoutMs: 20,
  };

  it("simulates the view call and decodes the result", async () => {
    vi.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      transactionData: {},
      result: { retval: xdr.ScVal.scvU32(7) },
    } as never);

    const read = createVaultViewReader(options);
    await expect(read("get_admin")).resolves.toBe(7);
  });

  it("returns null when the simulation has no result", async () => {
    vi.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      transactionData: {},
    } as never);

    const read = createVaultViewReader(options);
    await expect(read("get_config")).resolves.toBeNull();
  });

  it("throws with the view name on a simulation error", async () => {
    vi.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      error: "host invocation failed",
    } as never);

    const read = createVaultViewReader(options);
    await expect(read("get_adapter")).rejects.toThrow(
      "get_adapter: host invocation failed"
    );
  });

  it("times out a hung simulation", async () => {
    vi.spyOn(rpc.Server.prototype, "simulateTransaction").mockImplementation(
      () => new Promise(() => {})
    );

    const read = createVaultViewReader(options);
    await expect(read("is_paused")).rejects.toThrow(
      /vault view is_paused timed out after 20ms/
    );
  });
});

describe("paged collection", () => {
  const fullPage = <T>(item: T): T[] => Array.from({ length: 200 }, () => item);

  it("follows the admin history cursor and stops past the ledger range", async () => {
    const calls: Array<{ startLedger?: number; cursor?: string }> = [];
    const bundle = await collect({
      getRpcAdminHistory: async (_rpcUrl, _vault, options = {}) => {
        calls.push({
          ...(options.startLedger !== undefined
            ? { startLedger: options.startLedger }
            : {}),
          ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
        });
        if (!options.cursor) {
          return {
            actions: fullPage({
              action: "paused",
              ledgerSequence: 150,
              payload: { paused: true },
            } satisfies RpcAdminAction),
            nextCursor: "page-2",
          };
        }
        return {
          actions: fullPage({
            action: "paused",
            ledgerSequence: 500,
            payload: { paused: true },
          } satisfies RpcAdminAction),
          nextCursor: "page-3",
        };
      },
    });

    expect(calls).toEqual([{ startLedger: 100 }, { cursor: "page-2" }]);
    const admin = JSON.parse(bundle.files["admin-actions.json"] ?? "");
    expect(admin).toHaveLength(200);
    expect(
      admin.every((a: { ledgerSequence: number }) => a.ledgerSequence === 150)
    ).toBe(true);
  });

  it("stops after a short admin history page", async () => {
    let pages = 0;
    await collect({
      getRpcAdminHistory: async () => {
        pages += 1;
        return { actions: ADMIN_ACTIONS, nextCursor: "next" };
      },
    });
    expect(pages).toBe(1);
  });

  it("marks admin history as truncated at the page cap", async () => {
    const bundle = await collect({
      getRpcAdminHistory: async () => ({
        actions: fullPage(ADMIN_ACTIONS[0] as RpcAdminAction),
        nextCursor: "more",
      }),
    });
    const manifest = JSON.parse(bundle.files["snapshot.json"] ?? "");
    expect(manifest.sources.adminHistory.truncated).toBe(true);
  });

  it("pages vault events across the range and filters out-of-range events", async () => {
    const calls: string[] = [];
    const bundle = await collect({
      getVaultEvents: async (_rpcUrl, _vault, options) => {
        if ("cursor" in options && options.cursor) {
          calls.push(`cursor:${options.cursor}`);
          return {
            events: fullPage({
              ...(VAULT_EVENTS[1] as VaultEvent),
              ledgerSequence: 500,
            }),
            nextCursor: "page-3",
          };
        }
        calls.push(`start:${options.startLedger}-${options.endLedger}`);
        return {
          events: [
            { ...(VAULT_EVENTS[0] as VaultEvent), ledgerSequence: 50 },
            ...fullPage(VAULT_EVENTS[0] as VaultEvent).slice(1),
          ],
          nextCursor: "page-2",
        };
      },
    });

    expect(calls).toEqual(["start:100-200", "cursor:page-2"]);
    const events = JSON.parse(bundle.files["vault-events.json"] ?? "");
    expect(events).toHaveLength(199);
    expect(
      events.every(
        (event: { ledgerSequence: number }) => event.ledgerSequence === 101
      )
    ).toBe(true);
  });

  it("stops after a short vault events page", async () => {
    let pages = 0;
    await collect({
      getVaultEvents: async () => {
        pages += 1;
        return { events: VAULT_EVENTS, nextCursor: "next" };
      },
    });
    expect(pages).toBe(1);
  });

  it("marks vault events as truncated at the page cap", async () => {
    const bundle = await collect({
      getVaultEvents: async () => ({
        events: fullPage(VAULT_EVENTS[0] as VaultEvent),
        nextCursor: "more",
      }),
    });
    const manifest = JSON.parse(bundle.files["snapshot.json"] ?? "");
    expect(manifest.sources.vaultEvents.truncated).toBe(true);
  });
});

describe("failing sources and redaction", () => {
  it("records each failing source independently and keeps the rest", async () => {
    const bundle = await collect({
      getRpcAdminHistory: async () => {
        throw new Error("rpc down");
      },
      getVaultEvents: async () => {
        throw new Error("events down");
      },
      loadDeployedContracts: () => {
        throw new Error("no deployed entry");
      },
    });

    expect(bundle.errors.map((error) => error.source)).toEqual([
      "adminHistory",
      "vaultEvents",
      "deployedContracts",
    ]);
    expect(bundle.exitCode).toBe(1);
    expect(bundle.files["admin-actions.json"]).toBeUndefined();
    expect(bundle.files["vault-events.json"]).toBeUndefined();
    expect(bundle.files["vault-views.json"]).toBeDefined();
    expect(bundle.files["keeper-health.json"]).toBeDefined();
    const manifest = JSON.parse(bundle.files["snapshot.json"] ?? "");
    expect(manifest.sources.adminHistory.status).toBe("error");
    expect(manifest.sources.deployedContracts.status).toBe("error");
  });

  it("includes an error cause in the recorded message", async () => {
    const bundle = await collect({
      fetchKeeperHealth: async () => {
        const err = new Error("outer") as Error & { cause?: unknown };
        err.cause = new Error("inner");
        throw err;
      },
    });
    expect(bundle.errors).toEqual([
      { source: "keeperHealth", message: "outer: inner" },
    ]);
  });

  it("redacts secret-like values outside the MERIDIAN_ prefix", async () => {
    const bundle = await collect({
      env: { ...ENV, DEPLOY_TOKEN: "token-value-123456" },
      fetchKeeperHealth: async () => {
        throw new Error("upstream said token-value-123456");
      },
    });
    expect(allFileContent(bundle.files)).not.toContain("token-value-123456");
    expect(bundle.files["snapshot.json"]).toContain("[REDACTED]");
  });

  it("does not treat very short values as secrets", async () => {
    const bundle = await collect({
      env: { MERIDIAN_SHORT: "ab" },
      readVaultView: async () => "ab",
    });
    const views = JSON.parse(bundle.files["vault-views.json"] ?? "");
    expect(views.get_admin.value).toBe("ab");
    expect(bundle.files["snapshot.json"]).toContain('"MERIDIAN_SHORT"');
  });

  it("records no MERIDIAN_ names when none are set", async () => {
    const bundle = await collect({ env: {} });
    const manifest = JSON.parse(bundle.files["snapshot.json"] ?? "");
    expect(manifest.environment.meridianVariablesSet).toEqual([]);
  });

  it("drops milliseconds from the run directory timestamp", async () => {
    const bundle = await collect({
      now: () => new Date("2026-12-15T10:20:30.123Z"),
    });
    expect(bundle.directoryName).toBe(`testnet-${VAULT}-2026-12-15T10-20-30Z`);
  });
});
