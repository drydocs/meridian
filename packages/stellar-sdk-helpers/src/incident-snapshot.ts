// Read-only incident evidence collection for a live vault incident.
//
// Combines the evidence an operator would otherwise gather by hand — RPC admin
// history, vault events, the vault's view functions, the keeper health
// endpoint, and the deployed-contracts record — into one timestamped bundle
// written next to the operator's notes so the incident can be reviewed
// afterwards.
//
// Read-only by construction: nothing in this module imports a signing or
// submission helper, reads secret material, or submits a transaction. The
// only environment interaction is recording the *names* of the MERIDIAN_
// variables that are set, never their values. This property is asserted by
// incident-snapshot.test.ts (import-graph test) — keep the module that way.

import {
  Account,
  Contract,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { STELLAR_NETWORKS, withRaceTimeout } from "@meridian/shared";
import { getRpcAdminHistory, type RpcAdminAction } from "./admin-history";
import { getVaultEvents, type VaultEvent } from "./vault-events";

export type IncidentSnapshotNetwork = "testnet" | "mainnet";

/** Bumped when the snapshot bundle layout changes in a way reviewers must know. */
export const INCIDENT_SNAPSHOT_VERSION = 1;

/** View functions read directly off the vault contract. */
export const INCIDENT_SNAPSHOT_VIEWS = [
  "get_admin",
  "get_pending_admin",
  "is_paused",
  "get_adapter",
  "get_config",
  "get_total_assets",
  "get_total_shares",
  "get_share_price",
  "get_migration_snapshot",
] as const;

/** Wall-clock budget for a single evidence source before it counts as failed. */
export const INCIDENT_SNAPSHOT_SOURCE_TIMEOUT_MS = 30_000;

/** Upper bound on RPC pages per paged source, so a huge history cannot hang the run. */
const MAX_ADMIN_PAGES = 20;
const MAX_EVENT_PAGES = 200;

/** Error messages are evidence too, but one line is enough; cap runaway SDK dumps. */
const MAX_ERROR_MESSAGE_LENGTH = 500;
const MAX_KEEPER_HEALTH_BODY_LENGTH = 20_000;

/** Public read-only account used for view-call simulation (same dummy as tx.ts). */
const VIEW_SIMULATION_ACCOUNT =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

export interface LedgerRange {
  from: number;
  to: number;
}

export interface IncidentSnapshotError {
  /** Name of the evidence source that failed, e.g. "adminHistory" or "view:get_admin". */
  source: string;
  message: string;
}

/** One merged timeline row: an admin action or a vault event at a ledger. */
export interface TimelineEntry {
  ledger: number;
  /** Ledger close time as ISO 8601, when the RPC reported one. */
  timestamp?: string;
  transactionHash: string;
  kind: "admin_action" | "vault_event";
  /** On-chain action/event name, e.g. "paused" or "deposit". */
  type: string;
  /** Human-readable one-line summary of the payload. */
  summary: string;
}

export interface IncidentSnapshotBundle {
  snapshotVersion: number;
  /** UTC instant the bundle was collected. */
  generatedAt: string;
  network: IncidentSnapshotNetwork;
  vault: string;
  ledgerRange: LedgerRange;
  /** Names of the MERIDIAN_ environment variables that are set. Never values. */
  env: { meridianEnvVars: string[] };
  sources: {
    adminActions?: RpcAdminAction[];
    vaultEvents?: SerializedVaultEvent[];
    vaultViews?: Record<string, unknown>;
    keeperHealth?: unknown;
    deployedContract?: unknown;
  };
  errors: IncidentSnapshotError[];
  /** Admin actions and vault events merged in ascending ledger order. */
  timeline: TimelineEntry[];
}

export interface IncidentSnapshotOptions {
  network: IncidentSnapshotNetwork;
  vault: string;
  fromLedger: number;
  toLedger: number;
  /** Base URL of the Meridian API; keeper health is read from <base>/api/v1/keepers/health. */
  apiBaseUrl: string;
  /** Overrides the network's default Soroban RPC endpoint. */
  rpcUrl?: string;
  /** Injectable source functions and clock for tests. Defaults hit the live network. */
  deps?: Partial<IncidentSnapshotDeps>;
}

export interface IncidentSnapshotDeps {
  fetchAdminActions(
    vaultContractId: string,
    range: LedgerRange
  ): Promise<RpcAdminAction[]>;
  fetchVaultEvents(
    vaultContractId: string,
    range: LedgerRange
  ): Promise<VaultEvent[]>;
  callVaultView(view: string): Promise<unknown>;
  fetchKeeperHealth(apiBaseUrl: string): Promise<unknown>;
  loadDeployedContractEntry(network: IncidentSnapshotNetwork): Promise<unknown>;
  now(): Date;
  env: Record<string, string | undefined>;
  timeoutMs: number;
}

/* ───────────────────────────────────────────────────────────────────────────
 * Timeline
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * Merges admin actions and vault events into one list in ascending ledger
 * order, ties broken by timestamp, then transaction hash, then kind, so the
 * order is fully deterministic for a given set of events.
 */
export function buildTimeline(
  adminActions: RpcAdminAction[],
  vaultEvents: VaultEvent[]
): TimelineEntry[] {
  const fromAdmin = adminActions.map((action) => {
    const entry: TimelineEntry = {
      ledger: action.ledgerSequence,
      transactionHash: action.txHash ?? "unknown",
      kind: "admin_action",
      type: action.action,
      summary: summarizeAdminAction(action),
      ...(action.timestamp ? { timestamp: action.timestamp.toISOString() } : {}),
    };
    return entry;
  });

  const fromEvents = vaultEvents.map((event) => {
    const entry: TimelineEntry = {
      ledger: event.ledgerSequence,
      transactionHash: event.transactionHash,
      kind: "vault_event",
      type: event.type,
      summary: summarizeVaultEvent(event),
      ...(event.timestamp ? { timestamp: event.timestamp.toISOString() } : {}),
    };
    return entry;
  });

  return [...fromAdmin, ...fromEvents].sort(compareTimelineEntries);
}

function compareTimelineEntries(a: TimelineEntry, b: TimelineEntry): number {
  if (a.ledger !== b.ledger) return a.ledger - b.ledger;
  const timeDiff = timeOf(a.timestamp) - timeOf(b.timestamp);
  if (timeDiff !== 0) return timeDiff;
  if (a.transactionHash !== b.transactionHash) {
    return a.transactionHash < b.transactionHash ? -1 : 1;
  }
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  return a.type < b.type ? -1 : a.type > b.type ? 1 : 0;
}

function timeOf(timestamp: string | undefined): number {
  if (!timestamp) return 0;
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? parsed : 0;
}

function summarizeAdminAction(action: RpcAdminAction): string {
  const payload = action.payload;
  switch (action.action) {
    case "paused":
      return `set_paused ${"paused" in payload ? payload.paused : "unknown"}`;
    case "transfer":
      return `transfer_admin -> ${"newAdmin" in payload ? payload.newAdmin : "unknown"}`;
    case "accept":
      return `accept_admin ${"newAdmin" in payload ? payload.newAdmin : "unknown"}`;
    case "adapter":
      return `set_adapter -> ${"newAdapter" in payload ? payload.newAdapter : "unknown"}`;
    case "migrate":
      return `migrate_adapter ${"oldAdapter" in payload ? payload.oldAdapter : "unknown"} -> ${"newAdapter" in payload ? payload.newAdapter : "unknown"}`;
    case "mig_begin":
      return `begin_migration -> ${"newAdapter" in payload ? payload.newAdapter : "unknown"} (earliest ledger ${"earliestLedger" in payload ? payload.earliestLedger : "unknown"})`;
  }
}

function summarizeVaultEvent(event: VaultEvent): string {
  switch (event.type) {
    case "deposit":
      return `deposit ${event.amount} from ${event.caller}, minted ${event.sharesMinted}`;
    case "withdraw":
      return `withdraw ${event.shares} from ${event.caller}, out ${event.usdcOut}`;
    case "performance_fee":
      return `performance_fee ${event.fee} to treasury ${event.treasury}`;
    case "paused":
      return `set_paused ${event.paused}`;
    case "admin_transfer":
      return `transfer_admin -> ${event.newAdmin}`;
    case "admin_accept":
      return `accept_admin ${event.newAdmin}`;
    case "adapter_changed":
      return `set_adapter -> ${event.newAdapter}`;
    case "migration_started":
      return `begin_migration -> ${event.newAdapter} (earliest ledger ${event.earliestLedger})`;
    case "migration_completed":
      return `migrate_adapter ${event.oldAdapter} -> ${event.newAdapter}`;
    case "unknown":
      return "unrecognized event";
  }
}

/* ───────────────────────────────────────────────────────────────────────────
 * Environment variable names (names only, never values)
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * Returns the sorted names of the MERIDIAN_ environment variables that are
 * set. Values are deliberately not read: the bundle must never contain them.
 */
export function listMeridianEnvVarNames(
  env: Record<string, string | undefined>
): string[] {
  return Object.keys(env)
    .filter((name) => name.startsWith("MERIDIAN_") && env[name] !== undefined)
    .sort();
}

/* ───────────────────────────────────────────────────────────────────────────
 * Serialization helpers
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * A vault event with its raw RPC representation flattened into JSON-safe
 * form: the unparsed `raw` event is kept as base64 XDR for topics and value
 * so snapshot.json stays valid JSON (ScVal instances do not stringify).
 */
export type SerializedVaultEvent = Omit<VaultEvent, "raw" | "timestamp"> & {
  timestamp?: string;
  raw?: {
    id: string;
    ledger: number;
    txHash?: string;
    topics: Array<string | null>;
    value: string | null;
  };
};

export function serializeVaultEvent(event: VaultEvent): SerializedVaultEvent {
  if (event.type === "unknown") {
    const { timestamp, raw, ...rest } = event;
    return {
      ...rest,
      ...(timestamp ? { timestamp: timestamp.toISOString() } : {}),
      raw: {
        id: raw.id,
        ledger: raw.ledger,
        ...(raw.txHash ? { txHash: raw.txHash } : {}),
        topics: raw.topic.map((topic) => scValToBase64(topic)),
        value: scValToBase64(raw.value),
      },
    };
  }
  const { timestamp, ...rest } = event;
  return {
    ...rest,
    ...(timestamp ? { timestamp: timestamp.toISOString() } : {}),
  };
}

function scValToBase64(val: xdr.ScVal | undefined): string | null {
  if (!val) return null;
  try {
    return val.toXDR("base64");
  } catch {
    return null;
  }
}

/**
 * Converts a decoded contract value into something JSON.stringify can write:
 * bigints become strings, Dates become ISO strings, everything else passes
 * through. Returns the value unchanged when it is already JSON-safe.
 */
export function toJsonSafe(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => toJsonSafe(item));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = toJsonSafe(item);
    }
    return out;
  }
  return value;
}

/* ───────────────────────────────────────────────────────────────────────────
 * Markdown rendering
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * Renders the human-readable timeline.md: run context, the merged event list
 * (one line per event, transaction hash included), and any source failures.
 * Pure over the bundle — the unit tests build timelines without network calls.
 */
export function renderTimelineMarkdown(bundle: IncidentSnapshotBundle): string {
  const lines: string[] = [
    "# Incident timeline",
    "",
    `- Vault: ${bundle.vault}`,
    `- Network: ${bundle.network}`,
    `- Ledger range: ${bundle.ledgerRange.from}-${bundle.ledgerRange.to}`,
    `- Generated at: ${bundle.generatedAt}`,
    `- MERIDIAN_ env vars set: ${
      bundle.env.meridianEnvVars.join(", ") || "(none)"
    }`,
    "",
    "## Events (ascending ledger)",
    "",
  ];

  if (bundle.timeline.length === 0) {
    lines.push(
      "_No admin actions or vault events in the requested ledger range._"
    );
  } else {
    for (const entry of bundle.timeline) {
      const time = entry.timestamp ?? "time unavailable";
      lines.push(
        `- ledger ${entry.ledger} | ${time} | ${entry.kind} | ${entry.type} | ${entry.summary} | tx ${entry.transactionHash}`
      );
    }
  }

  if (bundle.errors.length > 0) {
    lines.push("", "## Source errors", "");
    for (const error of bundle.errors) {
      lines.push(`- ${error.source}: ${error.message}`);
    }
    lines.push(
      "",
      "_These sources failed or timed out during collection; every other source above is complete._"
    );
  }

  return `${lines.join("\n")}\n`;
}

/* ───────────────────────────────────────────────────────────────────────────
 * Collection
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * Collects every evidence source for the vault and ledger range. A source
 * that throws or exceeds its timeout is recorded in `errors` under its name;
 * every other source still lands in the bundle, so one down RPC endpoint
 * never costs the operator the rest of the evidence.
 */
export async function collectIncidentSnapshot(
  options: IncidentSnapshotOptions
): Promise<IncidentSnapshotBundle> {
  const deps = resolveDeps(options);
  const errors: IncidentSnapshotError[] = [];
  const range: LedgerRange = {
    from: options.fromLedger,
    to: options.toLedger,
  };

  const [adminActions, vaultEvents, keeperHealth, deployedContract] =
    await Promise.all([
      runSource(
        "adminHistory",
        errors,
        () => deps.fetchAdminActions(options.vault, range),
        deps.timeoutMs
      ),
      runSource(
        "vaultEvents",
        errors,
        () => deps.fetchVaultEvents(options.vault, range),
        deps.timeoutMs
      ),
      runSource(
        "keeperHealth",
        errors,
        () => deps.fetchKeeperHealth(options.apiBaseUrl),
        deps.timeoutMs
      ),
      runSource(
        "deployedContracts",
        errors,
        () => deps.loadDeployedContractEntry(options.network),
        deps.timeoutMs
      ),
    ]);

  const viewResults = await Promise.all(
    INCIDENT_SNAPSHOT_VIEWS.map(async (view) => ({
      view,
      value: await runSource(
        `view:${view}`,
        errors,
        () => deps.callVaultView(view),
        deps.timeoutMs
      ),
    }))
  );
  const vaultViews: Record<string, unknown> = {};
  for (const { view, value } of viewResults) {
    if (value !== undefined) {
      vaultViews[view] = toJsonSafe(value);
    }
  }

  // Trim to the requested ledger range: getRpcAdminHistory scans from
  // startLedger to the chain tip, so actions past `to` can arrive here.
  const adminInRange = (adminActions ?? []).filter(
    (action) =>
      action.ledgerSequence >= range.from && action.ledgerSequence <= range.to
  );
  const eventsInRange = (vaultEvents ?? []).filter(
    (event) =>
      event.ledgerSequence >= range.from && event.ledgerSequence <= range.to
  );

  return {
    snapshotVersion: INCIDENT_SNAPSHOT_VERSION,
    generatedAt: deps.now().toISOString(),
    network: options.network,
    vault: options.vault,
    ledgerRange: range,
    env: { meridianEnvVars: listMeridianEnvVarNames(deps.env) },
    sources: {
      ...(adminActions ? { adminActions: adminInRange } : {}),
      ...(vaultEvents
        ? { vaultEvents: eventsInRange.map(serializeVaultEvent) }
        : {}),
      ...(Object.keys(vaultViews).length > 0 ? { vaultViews } : {}),
      ...(keeperHealth !== undefined
        ? { keeperHealth: toJsonSafe(keeperHealth) }
        : {}),
      ...(deployedContract !== undefined
        ? { deployedContract: toJsonSafe(deployedContract) }
        : {}),
    },
    errors,
    timeline: buildTimeline(adminInRange, eventsInRange),
  };
}

async function runSource<T>(
  source: string,
  errors: IncidentSnapshotError[],
  fn: () => Promise<T>,
  timeoutMs: number
): Promise<T | undefined> {
  try {
    return await withRaceTimeout(fn, timeoutMs, `incident snapshot ${source}`);
  } catch (err) {
    errors.push({ source, message: errorMessage(err) });
    return undefined;
  }
}

export function errorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const firstLine = raw.split("\n", 1)[0]?.trim() ?? "";
  const message = firstLine || String(err);
  return message.length > MAX_ERROR_MESSAGE_LENGTH
    ? `${message.slice(0, MAX_ERROR_MESSAGE_LENGTH)}...`
    : message;
}

function resolveDeps(options: IncidentSnapshotOptions): IncidentSnapshotDeps {
  const injected = options.deps ?? {};
  const network = STELLAR_NETWORKS[options.network];
  const rpcUrl = options.rpcUrl ?? network.rpcUrl;
  const passphrase = network.passphrase;

  return {
    fetchAdminActions:
      injected.fetchAdminActions ??
      ((vaultContractId, range) =>
        fetchAllAdminActions(rpcUrl, vaultContractId, range.from)),
    fetchVaultEvents:
      injected.fetchVaultEvents ??
      ((vaultContractId, range) =>
        fetchAllVaultEvents(rpcUrl, vaultContractId, range)),
    callVaultView:
      injected.callVaultView ??
      ((view) => callVaultViewOnChain(rpcUrl, passphrase, options.vault, view)),
    fetchKeeperHealth:
      injected.fetchKeeperHealth ??
      ((apiBaseUrl) =>
        fetchKeeperHealth(
          apiBaseUrl,
          injected.timeoutMs ?? INCIDENT_SNAPSHOT_SOURCE_TIMEOUT_MS
        )),
    loadDeployedContractEntry:
      injected.loadDeployedContractEntry ?? loadDeployedContractEntry,
    now: injected.now ?? (() => new Date()),
    env: injected.env ?? process.env,
    timeoutMs: injected.timeoutMs ?? INCIDENT_SNAPSHOT_SOURCE_TIMEOUT_MS,
  };
}

/* ───────────────────────────────────────────────────────────────────────────
 * Default (live) source implementations — all reads, no signing, no submits
 * ──────────────────────────────────────────────────────────────────────── */

async function fetchAllAdminActions(
  rpcUrl: string,
  vaultContractId: string,
  fromLedger: number
): Promise<RpcAdminAction[]> {
  const actions: RpcAdminAction[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_ADMIN_PAGES; page += 1) {
    const result = await getRpcAdminHistory(rpcUrl, vaultContractId, {
      ...(cursor ? { cursor } : { startLedger: fromLedger }),
    });
    actions.push(...result.actions);
    if (!result.nextCursor) return actions;
    cursor = result.nextCursor;
  }
  return actions;
}

async function fetchAllVaultEvents(
  rpcUrl: string,
  vaultContractId: string,
  range: LedgerRange
): Promise<VaultEvent[]> {
  const events: VaultEvent[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_EVENT_PAGES; page += 1) {
    const result = await getVaultEvents(
      rpcUrl,
      vaultContractId,
      cursor ? { cursor } : { startLedger: range.from, endLedger: range.to }
    );
    events.push(...result.events);
    if (!result.nextCursor) return events;
    cursor = result.nextCursor;
  }
  return events;
}

/**
 * Reads one vault view function via transaction simulation, mirroring
 * tx.ts's simulateView. Deliberately re-implemented here instead of imported
 * so this module's import graph stays free of tx.ts's signing and submission
 * helpers (asserted by the import-graph unit test).
 */
async function callVaultViewOnChain(
  rpcUrl: string,
  passphrase: string,
  vaultContractId: string,
  view: string
): Promise<unknown> {
  const server = new rpc.Server(rpcUrl);
  const tx = new TransactionBuilder(
    new Account(VIEW_SIMULATION_ACCOUNT, "0"),
    { fee: "100", networkPassphrase: passphrase }
  )
    .addOperation(new Contract(vaultContractId).call(view))
    .setTimeout(0)
    .build();
  const simulation = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(
      `Simulation failed for ${view}: ${String(simulation.error)}`
    );
  }
  if (!rpc.Api.isSimulationSuccess(simulation) || !simulation.result) {
    return null;
  }
  return scValToNative(simulation.result.retval);
}

async function fetchKeeperHealth(
  apiBaseUrl: string,
  timeoutMs: number
): Promise<unknown> {
  const base = apiBaseUrl.endsWith("/") ? apiBaseUrl : `${apiBaseUrl}/`;
  const url = new URL("api/v1/keepers/health", base);
  const response = await fetch(url.toString(), {
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = text.slice(0, MAX_KEEPER_HEALTH_BODY_LENGTH);
  }
  return { status: response.status, ok: response.ok, body };
}

/**
 * Reads the network's entry from packages/shared/deployed-contracts.json.
 * The node:fs import is dynamic so bundlers that ship this package's index
 * to the browser never pull Node builtins into the graph statically.
 */
export async function loadDeployedContractEntry(
  network: IncidentSnapshotNetwork
): Promise<unknown> {
  const [{ readFile }, { fileURLToPath }] = await Promise.all([
    import("node:fs/promises"),
    import("node:url"),
  ]);
  const manifestPath = fileURLToPath(
    new URL("../../shared/deployed-contracts.json", import.meta.url)
  );
  const manifest = JSON.parse(
    await readFile(manifestPath, "utf8")
  ) as { contracts?: Record<string, unknown> };
  const entry = manifest.contracts?.[network];
  if (entry === undefined) {
    throw new Error(
      `deployed-contracts.json has no entry for network "${network}"`
    );
  }
  return entry;
}
