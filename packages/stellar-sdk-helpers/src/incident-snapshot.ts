// Read-only incident evidence collection for the Meridian vault.
//
// This module backs scripts/incident-snapshot.ts (issue #1570): it gathers
// admin history, vault events, vault view functions, keeper health and the
// deployed-contracts entry for one network into a timestamped bundle, and
// records the NAMES of set MERIDIAN_ environment variables - never values.
//
// The read path is deliberately self-contained. It never imports the
// signing/submission helpers in ./tx.ts or ./keeper-tx.ts, never reads a
// secret key, and never submits a transaction.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Account,
  BASE_FEE,
  Contract,
  rpc,
  scValToNative,
  StrKey,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import {
  getRpcAdminHistory,
  type RpcAdminAction,
  type RpcAdminHistoryOptions,
} from "./admin-history";
import type { StellarNetwork } from "./types";
import { getVaultEvents, type VaultEvent } from "./vault-events";

export const INCIDENT_SNAPSHOT_SCHEMA_VERSION = 1;

/** Default wall-clock budget for one evidence source. */
export const DEFAULT_SOURCE_TIMEOUT_MS = 15_000;

/** Upper bound on RPC pages fetched per paged source. */
const MAX_PAGES = 100;

/** Page size requested from Soroban RPC for both paged sources. */
const RPC_PAGE_SIZE = 200;

export const INCIDENT_SNAPSHOT_USAGE =
  "Usage: pnpm tsx scripts/incident-snapshot.ts --network <testnet|mainnet> " +
  "--vault <contract id> --from-ledger <n> --to-ledger <n> " +
  "--api-base-url <url>";

export class IncidentSnapshotUsageError extends Error {
  readonly exitCode = 2;

  constructor(message: string) {
    super(message);
    this.name = "IncidentSnapshotUsageError";
  }
}

/**
 * Races a promise against a timeout. Local to this module on purpose: the
 * shared helper lives in @meridian/shared, and importing it here would drag
 * the package's whole ESM entry into the CLI's CommonJS import graph.
 */
function withRaceTimeout<T>(
  fn: () => Promise<T>,
  ms: number,
  label: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const handle = setTimeout(
      () => reject(new Error(`${label} timed out after ${ms}ms`)),
      ms
    );
    fn().then(
      (value) => {
        clearTimeout(handle);
        resolve(value);
      },
      (err) => {
        clearTimeout(handle);
        reject(err);
      }
    );
  });
}

export interface IncidentSnapshotArgs {
  network: "testnet" | "mainnet";
  vault: string;
  fromLedger: number;
  toLedger: number;
  apiBaseUrl: string;
}

export interface ParsedIncidentSnapshotArgs {
  help: boolean;
  args?: IncidentSnapshotArgs;
}

const FLAG_NAMES = [
  "--network",
  "--vault",
  "--from-ledger",
  "--to-ledger",
  "--api-base-url",
] as const;

type FlagName = (typeof FLAG_NAMES)[number];

function parseLedgerFlag(flag: FlagName, raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new IncidentSnapshotUsageError(
      `Invalid ${flag} "${raw}"; expected a positive integer`
    );
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new IncidentSnapshotUsageError(
      `Invalid ${flag} "${raw}"; expected a positive integer`
    );
  }
  return value;
}

/**
 * Parses the CLI arguments. Throws {@link IncidentSnapshotUsageError} for an
 * unknown flag, a missing value, a missing required flag, or an invalid value;
 * the caller prints the usage message and exits with code 2.
 */
export function parseIncidentSnapshotArgs(
  argv: string[]
): ParsedIncidentSnapshotArgs {
  const values = new Map<FlagName, string>();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;
    if (arg === "--help" || arg === "-h") return { help: true };
    if (!arg.startsWith("--")) {
      throw new IncidentSnapshotUsageError(`Unknown argument: ${arg}`);
    }
    const equals = arg.indexOf("=");
    const flag = (equals === -1 ? arg : arg.slice(0, equals)) as FlagName;
    if (!(FLAG_NAMES as readonly string[]).includes(flag)) {
      throw new IncidentSnapshotUsageError(`Unknown argument: ${arg}`);
    }
    const inline = equals === -1 ? undefined : arg.slice(equals + 1);
    const value = inline ?? argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new IncidentSnapshotUsageError(`Missing value for ${flag}`);
    }
    values.set(flag, value);
    if (inline === undefined) i += 1;
  }

  const missing = FLAG_NAMES.find((flag) => !values.has(flag));
  if (missing) {
    throw new IncidentSnapshotUsageError(`Missing required flag: ${missing}`);
  }

  const network = values.get("--network") as string;
  if (network !== "testnet" && network !== "mainnet") {
    throw new IncidentSnapshotUsageError(
      `Invalid --network "${network}"; expected "testnet" or "mainnet"`
    );
  }

  const vault = values.get("--vault") as string;
  if (!StrKey.isValidContract(vault)) {
    throw new IncidentSnapshotUsageError(
      `Invalid --vault "${vault}"; expected a Stellar contract ID (C...)`
    );
  }

  const fromLedger = parseLedgerFlag(
    "--from-ledger",
    values.get("--from-ledger") as string
  );
  const toLedger = parseLedgerFlag(
    "--to-ledger",
    values.get("--to-ledger") as string
  );
  if (toLedger < fromLedger) {
    throw new IncidentSnapshotUsageError(
      "--to-ledger must be greater than or equal to --from-ledger"
    );
  }

  const apiBaseUrl = values.get("--api-base-url") as string;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(apiBaseUrl);
  } catch {
    throw new IncidentSnapshotUsageError(
      `Invalid --api-base-url "${apiBaseUrl}"; expected an http(s) URL`
    );
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new IncidentSnapshotUsageError(
      `Invalid --api-base-url "${apiBaseUrl}"; expected an http(s) URL`
    );
  }

  return {
    help: false,
    args: { network, vault, fromLedger, toLedger, apiBaseUrl },
  };
}

/** The vault view functions collected by the snapshot. */
export const VAULT_VIEW_METHODS = [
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

export type VaultViewMethod = (typeof VAULT_VIEW_METHODS)[number];

export interface KeeperHealthResponse {
  httpStatus: number;
  body: unknown;
}

export interface IncidentSnapshotDeps {
  /** Soroban RPC URL and passphrase for the selected network. */
  network: StellarNetwork;
  getRpcAdminHistory: typeof getRpcAdminHistory;
  getVaultEvents: typeof getVaultEvents;
  /** Simulates one read-only view call and returns its decoded value. */
  readVaultView: (method: VaultViewMethod) => Promise<unknown>;
  fetchKeeperHealth: (apiBaseUrl: string) => Promise<KeeperHealthResponse>;
  loadDeployedContracts: (network: StellarNetwork["network"]) => unknown;
  env: Record<string, string | undefined>;
  now: () => Date;
  timeoutMs?: number;
}

export interface SnapshotError {
  source: string;
  message: string;
}

export interface SnapshotSourceSummary {
  status: "ok" | "error" | "partial";
  file?: string;
  count?: number;
  httpStatus?: number;
  truncated?: boolean;
}

export interface IncidentSnapshotManifest {
  schemaVersion: number;
  generatedAt: string;
  network: StellarNetwork["network"];
  vault: string;
  ledgerRange: { from: number; to: number };
  apiBaseUrl: string;
  environment: { meridianVariablesSet: string[] };
  files: Record<string, string>;
  sources: Record<string, SnapshotSourceSummary>;
  errors: SnapshotError[];
}

export interface VaultViewResult {
  status: "ok" | "error";
  value?: unknown;
  message?: string;
}

export interface IncidentSnapshotBundle {
  /** Directory name: `<network>-<vault>-<UTC timestamp>`. */
  directoryName: string;
  manifest: IncidentSnapshotManifest;
  /** File name -> file content, including snapshot.json and timeline.md. */
  files: Record<string, string>;
  errors: SnapshotError[];
  exitCode: 0 | 1;
}

const FILE_NAMES = {
  manifest: "snapshot.json",
  timeline: "timeline.md",
  adminHistory: "admin-actions.json",
  vaultEvents: "vault-events.json",
  vaultViews: "vault-views.json",
  keeperHealth: "keeper-health.json",
  deployedContracts: "deployed-contracts.json",
} as const;

/** Formats a UTC timestamp for a Windows-safe directory name. */
function formatUtcTimestamp(date: Date): string {
  return date
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replace(/:/g, "-");
}

/** JSON with bigint (i128/u64 view results) rendered as decimal strings. */
function toJson(value: unknown): string {
  return (
    JSON.stringify(
      value,
      (_key, entry: unknown) =>
        typeof entry === "bigint" ? entry.toString() : entry,
      2
    ) + "\n"
  );
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    const cause =
      (err as Error & { cause?: unknown }).cause instanceof Error
        ? `: ${(err as Error & { cause: Error }).cause.message}`
        : "";
    return `${err.message}${cause}`;
  }
  return String(err);
}

// Environment values are never written to the bundle. As a last line of
// defence, any MERIDIAN_ value (or a value of a var named like a secret) is
// redacted from the serialized bundle if it somehow appears in an upstream
// error message or response body. Short values are skipped so a value like
// "true" cannot mangle ordinary evidence text.
const SECRET_LIKE_NAME = /SECRET|TOKEN|PASSWORD|CREDENTIAL|PRIVATE/i;

function scrubEnvValues(
  text: string,
  env: Record<string, string | undefined>
): string {
  let scrubbed = text;
  for (const [name, value] of Object.entries(env)) {
    if (!value || value.length < 4) continue;
    if (!name.startsWith("MERIDIAN_") && !SECRET_LIKE_NAME.test(name)) continue;
    scrubbed = scrubbed.split(value).join("[REDACTED]");
  }
  return scrubbed;
}

/**
 * Creates a read-only vault view reader: it simulates each view call against
 * the vault contract and decodes the result. It deliberately does not reuse
 * `simulateView` from ./tx.ts, because that module also exports the signing
 * and submission helpers the incident script must stay clear of.
 */
export function createVaultViewReader(options: {
  rpcUrl: string;
  vault: string;
  networkPassphrase: string;
  timeoutMs?: number;
}): (method: VaultViewMethod) => Promise<unknown> {
  const server = new rpc.Server(options.rpcUrl);
  const source = new Account(
    "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    "0"
  );
  const contract = new Contract(options.vault);
  const timeoutMs = options.timeoutMs ?? DEFAULT_SOURCE_TIMEOUT_MS;

  return async (method: VaultViewMethod) => {
    const tx = new TransactionBuilder(source, {
      fee: BASE_FEE,
      networkPassphrase: options.networkPassphrase,
    })
      .addOperation(contract.call(method))
      .setTimeout(0)
      .build();
    const sim = await withRaceTimeout(
      () => server.simulateTransaction(tx),
      timeoutMs,
      `vault view ${method}`
    );
    if (rpc.Api.isSimulationError(sim)) {
      throw new Error(`${method}: ${sim.error}`);
    }
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) return null;
    return scValToNative(sim.result.retval);
  };
}

/** Fetches GET /api/v1/keepers/health from the operator-supplied base URL. */
export async function fetchKeeperHealth(
  apiBaseUrl: string,
  timeoutMs: number = DEFAULT_SOURCE_TIMEOUT_MS
): Promise<KeeperHealthResponse> {
  const base = apiBaseUrl.endsWith("/") ? apiBaseUrl : `${apiBaseUrl}/`;
  const url = new URL("api/v1/keepers/health", base);
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = text.length > 0 ? (JSON.parse(text) as unknown) : null;
  } catch {
    // Non-JSON bodies (an HTML error page, say) stay as raw text evidence.
  }
  return { httpStatus: response.status, body };
}

function defaultDeployedContractsPath(): string {
  return fileURLToPath(
    new URL("../../../packages/shared/deployed-contracts.json", import.meta.url)
  );
}

/** Reads the entry for `network` from packages/shared/deployed-contracts.json. */
export function loadDeployedContractsEntry(
  network: StellarNetwork["network"],
  filePath: string = defaultDeployedContractsPath()
): unknown {
  const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
    contracts?: Record<string, unknown>;
  };
  const entry = parsed.contracts?.[network];
  if (entry === undefined) {
    throw new Error(
      `packages/shared/deployed-contracts.json has no entry for "${network}"`
    );
  }
  return entry;
}

async function collectAdminHistory(
  deps: IncidentSnapshotDeps,
  args: IncidentSnapshotArgs
): Promise<{ actions: RpcAdminAction[]; truncated: boolean }> {
  const actions: RpcAdminAction[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const options: RpcAdminHistoryOptions = cursor
      ? { cursor, limit: RPC_PAGE_SIZE }
      : { startLedger: args.fromLedger, limit: RPC_PAGE_SIZE };
    const result = await deps.getRpcAdminHistory(
      deps.network.rpcUrl,
      args.vault,
      options
    );
    actions.push(
      ...result.actions.filter(
        (action) =>
          action.ledgerSequence >= args.fromLedger &&
          action.ledgerSequence <= args.toLedger
      )
    );
    if (!result.nextCursor) return { actions, truncated: false };
    // A cursor continuation has no ledger bound: the RPC keeps scanning
    // towards the chain tip until it fills the page. A short page means the
    // scan already ran dry, so continuing would only cost another long scan.
    // (The parsed action count is a proxy for raw events, so a page dense
    // with non-admin events could end the scan early; MAX_PAGES and the
    // per-source timeout bound the other direction.)
    if (result.actions.length < RPC_PAGE_SIZE) {
      return { actions, truncated: false };
    }
    // Events come back in ascending ledger order, so once a page is past the
    // range every later page is too.
    if (
      result.actions.every((action) => action.ledgerSequence > args.toLedger)
    ) {
      return { actions, truncated: false };
    }
    cursor = result.nextCursor;
  }

  return { actions, truncated: true };
}

async function collectVaultEvents(
  deps: IncidentSnapshotDeps,
  args: IncidentSnapshotArgs
): Promise<{ events: VaultEvent[]; truncated: boolean }> {
  const events: VaultEvent[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = cursor
      ? await deps.getVaultEvents(deps.network.rpcUrl, args.vault, {
          cursor,
          pageSize: RPC_PAGE_SIZE,
        })
      : await deps.getVaultEvents(deps.network.rpcUrl, args.vault, {
          startLedger: args.fromLedger,
          endLedger: args.toLedger,
          pageSize: RPC_PAGE_SIZE,
        });
    events.push(
      ...result.events.filter(
        (event) =>
          event.ledgerSequence >= args.fromLedger &&
          event.ledgerSequence <= args.toLedger
      )
    );
    if (!result.nextCursor) return { events, truncated: false };
    // The ranged first request stops at --to-ledger, but a cursor
    // continuation is unbounded and scans towards the chain tip. A short page
    // means there is nothing left; a page past the range means we are done.
    if (result.events.length < RPC_PAGE_SIZE) {
      return { events, truncated: false };
    }
    if (result.events.every((event) => event.ledgerSequence > args.toLedger)) {
      return { events, truncated: false };
    }
    cursor = result.nextCursor;
  }

  return { events, truncated: true };
}

async function collectVaultViews(
  deps: IncidentSnapshotDeps,
  timeoutMs: number,
  errors: SnapshotError[]
): Promise<Record<string, VaultViewResult>> {
  const settled = await Promise.all(
    VAULT_VIEW_METHODS.map(async (method): Promise<VaultViewResult> => {
      try {
        const value = await withRaceTimeout(
          () => deps.readVaultView(method),
          timeoutMs,
          `vault view ${method}`
        );
        return { status: "ok", value };
      } catch (err) {
        const message = errorMessage(err);
        errors.push({ source: `vaultViews.${method}`, message });
        return { status: "error", message };
      }
    })
  );

  const results: Record<string, VaultViewResult> = {};
  VAULT_VIEW_METHODS.forEach((method, index) => {
    results[method] = settled[index] as VaultViewResult;
  });
  return results;
}

function describeVaultEvent(event: VaultEvent): string {
  switch (event.type) {
    case "deposit":
      return `caller=${event.caller} amount=${event.amount} adapterSharesCredited=${event.adapterSharesCredited} sharesMinted=${event.sharesMinted}`;
    case "withdraw":
      return `caller=${event.caller} shares=${event.shares} usdcOut=${event.usdcOut}`;
    case "performance_fee":
      return `caller=${event.caller} treasury=${event.treasury} fee=${event.fee} treasuryShares=${event.treasuryShares}`;
    case "paused":
      return `paused=${event.paused}`;
    case "admin_transfer":
    case "admin_accept":
      return `newAdmin=${event.newAdmin}`;
    case "adapter_changed":
      return `newAdapter=${event.newAdapter}`;
    case "migration_started":
      return `newAdapter=${event.newAdapter} earliestLedger=${event.earliestLedger}`;
    case "migration_completed":
      return `oldAdapter=${event.oldAdapter} newAdapter=${event.newAdapter}`;
    case "unknown":
      return "unrecognized event payload";
  }
}

interface TimelineEntry {
  ledger: number;
  source: "admin" | "vault";
  kind: string;
  transactionHash: string | undefined;
  details: string;
}

function timelineEntries(
  adminActions: RpcAdminAction[],
  vaultEvents: VaultEvent[]
): TimelineEntry[] {
  const entries: TimelineEntry[] = [
    ...adminActions.map((action): TimelineEntry => ({
      ledger: action.ledgerSequence,
      source: "admin",
      kind: action.action,
      transactionHash: action.txHash,
      details: JSON.stringify(action.payload),
    })),
    ...vaultEvents.map((event): TimelineEntry => ({
      ledger: event.ledgerSequence,
      source: "vault",
      kind: event.type,
      transactionHash: event.transactionHash,
      details: describeVaultEvent(event),
    })),
  ];
  // Stable sort: ties keep admin actions ahead of vault events.
  return entries.sort((a, b) => a.ledger - b.ledger);
}

/** Builds timeline.md: admin actions and vault events in ascending ledger order. */
export function buildTimelineMarkdown(options: {
  args: IncidentSnapshotArgs;
  generatedAt: Date;
  adminActions: RpcAdminAction[];
  vaultEvents: VaultEvent[];
}): string {
  const { args, generatedAt, adminActions, vaultEvents } = options;
  const lines = [
    "# Incident snapshot timeline",
    "",
    `Network: ${args.network}`,
    `Vault: ${args.vault}`,
    `Ledger range: ${args.fromLedger}-${args.toLedger}`,
    `Generated: ${generatedAt.toISOString()}`,
    "",
    `Admin actions: ${adminActions.length}`,
    `Vault events: ${vaultEvents.length}`,
    "",
  ];

  const entries = timelineEntries(adminActions, vaultEvents);
  if (entries.length === 0) {
    lines.push(
      "No admin actions or vault events in the selected ledger range."
    );
  }
  for (const entry of entries) {
    const tx = entry.transactionHash ?? "unknown";
    lines.push(
      `- ${entry.ledger} | ${entry.source} | ${entry.kind} | tx ${tx} | ${entry.details}`
    );
  }

  return lines.join("\n") + "\n";
}

function meridianVariableNames(
  env: Record<string, string | undefined>
): string[] {
  // Names only: values are never read out of `env` here.
  return Object.keys(env)
    .filter((name) => name.startsWith("MERIDIAN_"))
    .sort();
}

/**
 * Collects every evidence source, isolating failures: a source that throws or
 * times out is recorded under `errors` and the rest of the bundle is still
 * produced. The returned exit code is 1 when any source failed.
 */
export async function collectIncidentSnapshot(options: {
  args: IncidentSnapshotArgs;
  deps: IncidentSnapshotDeps;
}): Promise<IncidentSnapshotBundle> {
  const { args, deps } = options;
  const generatedAt = deps.now();
  const timeoutMs = deps.timeoutMs ?? DEFAULT_SOURCE_TIMEOUT_MS;
  const errors: SnapshotError[] = [];
  const sources: Record<string, SnapshotSourceSummary> = {};
  const files: Record<string, string> = {};

  let adminActions: RpcAdminAction[] = [];
  try {
    const collected = await withRaceTimeout(
      () => collectAdminHistory(deps, args),
      timeoutMs,
      "admin history"
    );
    adminActions = collected.actions;
    files[FILE_NAMES.adminHistory] = toJson(adminActions);
    sources.adminHistory = {
      status: "ok",
      file: FILE_NAMES.adminHistory,
      count: adminActions.length,
      ...(collected.truncated ? { truncated: true } : {}),
    };
  } catch (err) {
    const message = errorMessage(err);
    errors.push({ source: "adminHistory", message });
    sources.adminHistory = { status: "error", file: FILE_NAMES.adminHistory };
  }

  let vaultEvents: VaultEvent[] = [];
  try {
    const collected = await withRaceTimeout(
      () => collectVaultEvents(deps, args),
      timeoutMs,
      "vault events"
    );
    vaultEvents = collected.events;
    files[FILE_NAMES.vaultEvents] = toJson(vaultEvents);
    sources.vaultEvents = {
      status: "ok",
      file: FILE_NAMES.vaultEvents,
      count: vaultEvents.length,
      ...(collected.truncated ? { truncated: true } : {}),
    };
  } catch (err) {
    const message = errorMessage(err);
    errors.push({ source: "vaultEvents", message });
    sources.vaultEvents = { status: "error", file: FILE_NAMES.vaultEvents };
  }

  const views = await collectVaultViews(deps, timeoutMs, errors);
  files[FILE_NAMES.vaultViews] = toJson(views);
  const failedViews = Object.values(views).filter(
    (view) => view.status === "error"
  ).length;
  sources.vaultViews = {
    status: failedViews === 0 ? "ok" : "partial",
    file: FILE_NAMES.vaultViews,
    count: Object.keys(views).length - failedViews,
  };

  try {
    const health = await withRaceTimeout(
      () => deps.fetchKeeperHealth(args.apiBaseUrl),
      timeoutMs,
      "keeper health"
    );
    files[FILE_NAMES.keeperHealth] = toJson(health);
    if (health.httpStatus >= 400) {
      const message = `GET /api/v1/keepers/health returned HTTP ${health.httpStatus}`;
      errors.push({ source: "keeperHealth", message });
      sources.keeperHealth = {
        status: "error",
        file: FILE_NAMES.keeperHealth,
        httpStatus: health.httpStatus,
      };
    } else {
      sources.keeperHealth = {
        status: "ok",
        file: FILE_NAMES.keeperHealth,
        httpStatus: health.httpStatus,
      };
    }
  } catch (err) {
    const message = errorMessage(err);
    errors.push({ source: "keeperHealth", message });
    sources.keeperHealth = { status: "error", file: FILE_NAMES.keeperHealth };
  }

  try {
    const entry = deps.loadDeployedContracts(args.network);
    files[FILE_NAMES.deployedContracts] = toJson(entry);
    sources.deployedContracts = {
      status: "ok",
      file: FILE_NAMES.deployedContracts,
    };
  } catch (err) {
    const message = errorMessage(err);
    errors.push({ source: "deployedContracts", message });
    sources.deployedContracts = {
      status: "error",
      file: FILE_NAMES.deployedContracts,
    };
  }

  const meridianVariablesSet = meridianVariableNames(deps.env);
  sources.environment = { status: "ok", file: FILE_NAMES.manifest };

  files[FILE_NAMES.timeline] = buildTimelineMarkdown({
    args,
    generatedAt,
    adminActions,
    vaultEvents,
  });

  const manifest: IncidentSnapshotManifest = {
    schemaVersion: INCIDENT_SNAPSHOT_SCHEMA_VERSION,
    generatedAt: generatedAt.toISOString(),
    network: args.network,
    vault: args.vault,
    ledgerRange: { from: args.fromLedger, to: args.toLedger },
    apiBaseUrl: args.apiBaseUrl,
    environment: { meridianVariablesSet },
    files: { ...FILE_NAMES },
    sources,
    errors,
  };
  files[FILE_NAMES.manifest] = toJson(manifest);

  // Final guard: no environment value may appear anywhere in the bundle.
  for (const [name, content] of Object.entries(files)) {
    files[name] = scrubEnvValues(content, deps.env);
  }

  return {
    directoryName: `${args.network}-${args.vault}-${formatUtcTimestamp(generatedAt)}`,
    manifest,
    files,
    errors,
    exitCode: errors.length > 0 ? 1 : 0,
  };
}

/** Writes the bundle and returns the directory it was written to. */
export function writeIncidentSnapshotBundle(
  outputRoot: string,
  bundle: IncidentSnapshotBundle
): string {
  const directory = join(outputRoot, bundle.directoryName);
  mkdirSync(directory, { recursive: true });
  for (const [name, content] of Object.entries(bundle.files)) {
    writeFileSync(join(directory, name), content, "utf8");
  }
  return directory;
}
