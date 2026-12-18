import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rpc, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import type { RpcAdminAction } from "./admin-history";
import {
  buildTimeline,
  collectIncidentSnapshot,
  INCIDENT_SNAPSHOT_VIEWS,
  listMeridianEnvVarNames,
  loadDeployedContractEntry,
  renderTimelineMarkdown,
  serializeVaultEvent,
  toJsonSafe,
  type IncidentSnapshotBundle,
} from "./incident-snapshot";
import type { VaultEvent } from "./vault-events";

const VAULT = "CBRAD5MD7CCXNXRLRGTRKG4NNZKR3N643VUEBNJGWB2L6KLZDLFWMXHQ";
const CALLER = "GC7MCAT5QBXWXOUDN57SFAM3T353J7KMNVDRK4J5ZSILUJVRL7M3OUIN";

/* ── Recorded fixtures (no live network calls) ─────────────────────────── */

const pausedAction: RpcAdminAction = {
  action: "paused",
  ledgerSequence: 100,
  timestamp: new Date("2026-01-01T00:00:00Z"),
  txHash: "hash-admin-paused",
  payload: { paused: true },
};

const migrateAction: RpcAdminAction = {
  action: "migrate",
  ledgerSequence: 110,
  timestamp: new Date("2026-01-01T00:10:00Z"),
  txHash: "hash-admin-migrate",
  payload: { oldAdapter: "COLD1", newAdapter: "CNEW1" },
} as unknown as RpcAdminAction;

const depositEvent: VaultEvent = {
  type: "deposit",
  id: "event-deposit",
  ledgerSequence: 105,
  transactionHash: "hash-deposit",
  timestamp: new Date("2026-01-01T00:05:00Z"),
  caller: CALLER,
  amount: "500",
  adapterSharesCredited: "490",
  sharesMinted: "480",
};

function unknownEvent(ledger: number): VaultEvent {
  const raw = {
    type: "contract",
    ledger,
    ledgerClosedAt: "2026-01-01T00:20:00Z",
    id: `event-raw-${ledger}`,
    pagingToken: "pt",
    topic: [xdr.ScVal.scvSymbol("mystery")],
    value: xdr.ScVal.scvU32(7),
    inSuccessfulContractCall: true,
    txHash: "hash-raw",
  } as unknown as rpc.Api.EventResponse;
  return {
    type: "unknown",
    id: `event-raw-${ledger}`,
    ledgerSequence: ledger,
    transactionHash: "hash-raw",
    timestamp: new Date("2026-01-01T00:20:00Z"),
    raw,
  };
}

/** Action emitted past the requested `to` ledger: collected but out of range. */
const outOfRangeAction: RpcAdminAction = {
  action: "adapter",
  ledgerSequence: 500,
  timestamp: new Date("2026-01-01T01:00:00Z"),
  txHash: "hash-late",
  payload: { newAdapter: "CLATE1" },
} as unknown as RpcAdminAction;

function baseDeps() {
  return {
    fetchAdminActions: vi.fn().mockResolvedValue([pausedAction, outOfRangeAction]),
    fetchVaultEvents: vi.fn().mockResolvedValue([depositEvent, unknownEvent(120)]),
    callVaultView: vi.fn(async (view: string) =>
      view === "get_total_assets" ? 123_456n : `value-for-${view}`
    ),
    fetchKeeperHealth: vi
      .fn()
      .mockResolvedValue({ status: 200, ok: true, body: { status: "ok" } }),
    loadDeployedContractEntry: vi
      .fn()
      .mockResolvedValue({ vault: { address: VAULT } }),
    now: () => new Date("2026-01-02T03:04:05.678Z"),
    env: {
      MERIDIAN_ALERT_WEBHOOK_URL: "https://hooks.example.com/secret-value",
      MERIDIAN_KEEPER_SECRET_KEY: "S-secret-value",
      HOME: "/home/operator",
    } as Record<string, string | undefined>,
    timeoutMs: 1_000,
  };
}

async function collectWith(deps: Partial<ReturnType<typeof baseDeps>>) {
  return collectIncidentSnapshot({
    network: "testnet",
    vault: VAULT,
    fromLedger: 100,
    toLedger: 200,
    apiBaseUrl: "https://api.example.com",
    deps: deps as never,
  });
}

/* ── Timeline ──────────────────────────────────────────────────────────── */

describe("buildTimeline", () => {
  it("merges admin actions and vault events in ascending ledger order", () => {
    // Deliberately unsorted input: the builder, not the caller, orders events.
    const timeline = buildTimeline(
      [migrateAction, pausedAction],
      [depositEvent, unknownEvent(120)]
    );

    expect(timeline.map((entry) => entry.ledger)).toEqual([100, 105, 110, 120]);
    expect(timeline[0]).toMatchObject({
      ledger: 100,
      kind: "admin_action",
      type: "paused",
      transactionHash: "hash-admin-paused",
      summary: "set_paused true",
    });
    expect(timeline[1]).toMatchObject({
      kind: "vault_event",
      type: "deposit",
      transactionHash: "hash-deposit",
    });
    expect(timeline[3]).toMatchObject({
      kind: "vault_event",
      type: "unknown",
      summary: "unrecognized event",
    });
  });

  it("breaks ledger ties deterministically by timestamp then hash", () => {
    const earlier: RpcAdminAction = {
      ...pausedAction,
      txHash: "hash-b",
      timestamp: new Date("2026-01-01T00:00:00Z"),
    };
    const laterSameLedger: RpcAdminAction = {
      ...pausedAction,
      txHash: "hash-a",
      timestamp: new Date("2026-01-01T00:00:05Z"),
    };
    const timeline = buildTimeline([laterSameLedger, earlier], []);
    expect(timeline.map((entry) => entry.transactionHash)).toEqual([
      "hash-b",
      "hash-a",
    ]);
  });

  it("falls back to 'unknown' when an admin action has no transaction hash", () => {
    const noHash: RpcAdminAction = {
      action: "paused",
      ledgerSequence: 100,
      timestamp: new Date("2026-01-01T00:00:00Z"),
      payload: { paused: true },
    };
    const timeline = buildTimeline([noHash], []);
    expect(timeline[0]?.transactionHash).toBe("unknown");
  });
});

/* ── Collection ────────────────────────────────────────────────────────── */

describe("collectIncidentSnapshot", () => {
  it("collects every source and trims the timeline to the ledger range", async () => {
    const deps = baseDeps();
    const bundle = await collectWith(deps);

    expect(bundle.snapshotVersion).toBe(1);
    expect(bundle.generatedAt).toBe("2026-01-02T03:04:05.678Z");
    expect(bundle.ledgerRange).toEqual({ from: 100, to: 200 });

    // The out-of-range admin action (ledger 500) is recorded nowhere.
    expect(bundle.sources.adminActions?.map((a) => a.txHash)).toEqual([
      "hash-admin-paused",
    ]);
    expect(bundle.sources.vaultEvents?.map((e) => e.type)).toEqual([
      "deposit",
      "unknown",
    ]);
    expect(Object.keys(bundle.sources.vaultViews ?? {}).sort()).toEqual(
      [...INCIDENT_SNAPSHOT_VIEWS].sort()
    );
    expect(bundle.sources.vaultViews?.get_total_assets).toBe("123456");
    expect(bundle.sources.keeperHealth).toEqual({
      status: 200,
      ok: true,
      body: { status: "ok" },
    });
    expect(bundle.sources.deployedContract).toEqual({
      vault: { address: VAULT },
    });
    expect(bundle.errors).toEqual([]);
    expect(bundle.timeline.map((entry) => entry.ledger)).toEqual([
      100, 105, 120,
    ]);
  });

  it("serializes unknown vault events as base64 XDR so snapshot.json stays valid", async () => {
    const bundle = await collectWith(baseDeps());
    const raw = bundle.sources.vaultEvents?.[1]?.raw;
    expect(raw?.value).toBe(xdr.ScVal.scvU32(7).toXDR("base64"));
    expect(() => JSON.stringify(bundle)).not.toThrow();
  });

  it("records only MERIDIAN_ env var names and never any value", async () => {
    const bundle = await collectWith(baseDeps());

    expect(bundle.env.meridianEnvVars).toEqual([
      "MERIDIAN_ALERT_WEBHOOK_URL",
      "MERIDIAN_KEEPER_SECRET_KEY",
    ]);
    const serialized = JSON.stringify(bundle);
    expect(serialized).not.toContain("hooks.example.com");
    expect(serialized).not.toContain("S-secret-value");
    expect(serialized).not.toContain("/home/operator");
  });

  it("records the failed source in errors and still bundles every other source", async () => {
    const deps = baseDeps();
    deps.fetchKeeperHealth = vi.fn().mockRejectedValue(new Error("boom"));
    deps.fetchAdminActions = vi.fn().mockRejectedValue(new Error("rpc down"));

    const bundle = await collectWith(deps);

    expect(bundle.errors.map((error) => error.source).sort()).toEqual([
      "adminHistory",
      "keeperHealth",
    ]);
    expect(bundle.errors.find((e) => e.source === "adminHistory")?.message).toBe(
      "rpc down"
    );
    expect(bundle.errors.find((e) => e.source === "keeperHealth")?.message).toBe(
      "boom"
    );
    expect(bundle.sources.keeperHealth).toBeUndefined();
    expect(bundle.sources.adminActions).toBeUndefined();
    // Every other source is still present.
    expect(bundle.sources.vaultEvents).toHaveLength(2);
    expect(Object.keys(bundle.sources.vaultViews ?? {})).toHaveLength(
      INCIDENT_SNAPSHOT_VIEWS.length
    );
    expect(bundle.sources.deployedContract).toBeDefined();
    // The timeline still covers the sources that succeeded.
    expect(bundle.timeline).toHaveLength(2);
  });

  it("records a timed-out source with its name in errors", async () => {
    const deps = baseDeps();
    deps.fetchVaultEvents = vi.fn().mockReturnValue(new Promise(() => {}));
    deps.timeoutMs = 20;

    const bundle = await collectWith(deps);

    const eventError = bundle.errors.find((e) => e.source === "vaultEvents");
    expect(eventError?.message).toContain("timed out");
    expect(bundle.sources.vaultEvents).toBeUndefined();
    expect(bundle.sources.adminActions).toBeDefined();
  });

  it("records a failing view function under its own source name", async () => {
    const deps = baseDeps();
    deps.callVaultView = vi.fn(async (view: string) => {
      if (view === "get_config") throw new Error("scError");
      return "ok";
    });

    const bundle = await collectWith(deps);

    expect(bundle.errors).toEqual([{ source: "view:get_config", message: "scError" }]);
    expect(bundle.sources.vaultViews?.get_config).toBeUndefined();
    expect(bundle.sources.vaultViews?.get_admin).toBe("ok");
  });

  it("collapses multi-line error messages to one line", async () => {
    const deps = baseDeps();
    deps.fetchKeeperHealth = vi
      .fn()
      .mockRejectedValue(new Error("line one\nline two"));

    const bundle = await collectWith(deps);
    expect(bundle.errors[0]?.message).toBe("line one");
  });
});

/* ── Environment variable names ────────────────────────────────────────── */

describe("listMeridianEnvVarNames", () => {
  it("lists only set MERIDIAN_ variables, sorted, without values", () => {
    expect(
      listMeridianEnvVarNames({
        MERIDIAN_ALERT_WEBHOOK_URL: "value",
        MERIDIAN_KEEPER_SECRET_KEY: "value",
        OTHER_VAR: "value",
        MERIDIAN_EMPTY: "",
      })
    ).toEqual(["MERIDIAN_ALERT_WEBHOOK_URL", "MERIDIAN_EMPTY", "MERIDIAN_KEEPER_SECRET_KEY"]);
  });
});

/* ── Serialization helpers ─────────────────────────────────────────────── */

describe("toJsonSafe", () => {
  it("converts bigints and dates so JSON.stringify cannot throw", () => {
    const json = JSON.parse(
      JSON.stringify(
        toJsonSafe({ amount: 7n, at: new Date("2026-01-01T00:00:00Z"), nested: [1n] })
      )
    );
    expect(json).toEqual({
      amount: "7",
      at: "2026-01-01T00:00:00.000Z",
      nested: ["1"],
    });
  });
});

describe("serializeVaultEvent", () => {
  it("flattens the raw RPC event of an unknown event into base64 XDR", () => {
    const serialized = serializeVaultEvent(unknownEvent(120));
    expect(serialized.type).toBe("unknown");
    expect(serialized.timestamp).toBe("2026-01-01T00:20:00.000Z");
    expect(serialized.raw?.txHash).toBe("hash-raw");
    expect(serialized.raw?.topics).toHaveLength(1);
    expect(serialized.raw?.value).toBe(xdr.ScVal.scvU32(7).toXDR("base64"));
  });

  it("keeps known events as-is with an ISO timestamp", () => {
    const serialized = serializeVaultEvent(depositEvent);
    expect(serialized).toMatchObject({
      type: "deposit",
      amount: "500",
      timestamp: "2026-01-01T00:05:00.000Z",
    });
    expect(serialized.raw).toBeUndefined();
  });
});

/* ── Markdown rendering ────────────────────────────────────────────────── */

describe("renderTimelineMarkdown", () => {
  it("renders one line per event with the transaction hash and an errors section", async () => {
    const deps = baseDeps();
    deps.fetchKeeperHealth = vi.fn().mockRejectedValue(new Error("boom"));
    const bundle: IncidentSnapshotBundle = await collectWith(deps);

    const markdown = renderTimelineMarkdown(bundle);
    expect(markdown).toContain("# Incident timeline");
    expect(markdown).toContain("- Vault: " + VAULT);
    expect(markdown).toContain("tx hash-admin-paused");
    expect(markdown).toContain("tx hash-deposit");
    expect(markdown).not.toContain("hash-late");
    expect(markdown).toContain("## Source errors");
    expect(markdown).toContain("- keeperHealth: boom");
    expect(markdown).toContain("MERIDIAN_ALERT_WEBHOOK_URL");
  });

  it("states when the ledger range contains no events", () => {
    const bundle: IncidentSnapshotBundle = {
      snapshotVersion: 1,
      generatedAt: "2026-01-02T03:04:05.678Z",
      network: "testnet",
      vault: VAULT,
      ledgerRange: { from: 1, to: 2 },
      env: { meridianEnvVars: [] },
      sources: {},
      errors: [],
      timeline: [],
    };
    expect(renderTimelineMarkdown(bundle)).toContain(
      "_No admin actions or vault events in the requested ledger range._"
    );
  });
});

/* ── Deployed-contracts entry (read from the repo, no network) ─────────── */

describe("loadDeployedContractEntry", () => {
  it.each(["testnet", "mainnet"] as const)(
    "returns the %s entry from packages/shared/deployed-contracts.json",
    async (network) => {
      const entry = (await loadDeployedContractEntry(network)) as {
        vault?: { address?: string };
      };
      expect(entry.vault?.address).toMatch(/^C[A-Z2-7]{55}$/);
    }
  );
});

/* ── Import graph: read-only by construction ───────────────────────────── */

describe("incident snapshot import graph", () => {
  const SCRIPT_PATH = fileURLToPath(
    new URL("../../../scripts/incident-snapshot.ts", import.meta.url)
  );

  /** Modules that contain signing or transaction-submission helpers. */
  const FORBIDDEN_MODULE_NAMES = new Set([
    "keeper-tx.ts",
    "tx.ts",
    "signing.ts",
    "submission.ts",
  ]);

  /** Any occurrence in the import graph fails the test. */
  const FORBIDDEN_CODE: RegExp[] = [
    /sendTransaction/,
    /signTransaction/,
    /signAndSubmit/,
    /submitTx/,
    /prepareSorobanTx/,
    /fromSecret/,
    /Keypair/,
    /\.sign\(/,
    /MERIDIAN_[A-Z0-9_]*SECRET/,
  ];

  function localImports(source: string): string[] {
    const specifiers: string[] = [];
    const patterns = [
      /import\s[^;'"()]*?from\s*["']([^"']+)["']/g,
      /export\s[^;'"()]*?from\s*["']([^"']+)["']/g,
      /import\s*\(\s*["']([^"']+)["']\s*\)/g,
    ];
    for (const pattern of patterns) {
      for (const match of source.matchAll(pattern)) {
        const specifier = match[1];
        if (specifier) specifiers.push(specifier);
      }
    }
    return specifiers;
  }

  function resolveLocalImport(fromFile: string, specifier: string): string | null {
    if (!specifier.startsWith(".")) return null; // bare or node: specifier
    const base = resolve(dirname(fromFile), specifier);
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
    return null;
  }

  it("pulls in no signing or submission helper anywhere in its local import graph", () => {
    const graph = new Set<string>();
    const queue = [SCRIPT_PATH];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (graph.has(file)) continue;
      graph.add(file);

      const source = readFileSync(file, "utf8");
      expect(
        FORBIDDEN_CODE.some((pattern) => pattern.test(source)),
        `${file} must not reference signing, submission, or secret material`
      ).toBe(false);

      for (const specifier of localImports(source)) {
        const resolved = resolveLocalImport(file, specifier);
        if (resolved) queue.push(resolved);
      }
    }

    expect(graph.size).toBeGreaterThan(1);
    for (const file of graph) {
      expect(
        FORBIDDEN_MODULE_NAMES.has(file.replace(/\\/g, "/").split("/").pop() ?? ""),
        `${file} is a signing or submission helper module`
      ).toBe(false);
    }
  });
});
