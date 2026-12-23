import { Address, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { withRaceTimeout } from "@meridian/shared";
import type { StellarNetwork } from "./types";

/* ───────────────────────────────────────────────────────────────────────────
 * Horizon-based admin history (issue #616)
 * Reads past admin actions by scanning Horizon `invoke_host_function`
 * operations. This is the data source confirmed in the upstream codebase and
 * is covered by admin-history.test.ts.
 * ──────────────────────────────────────────────────────────────────────── */

export interface AdminAction {
  id: string;
  type: AdminActionType;
  timestamp: string;
  transactionHash: string;
  sourceAccount: string;
  summary: string;
  details: Record<string, unknown>;
}

export type AdminActionType =
  | "set_admin"
  | "set_paused"
  | "set_adapter"
  | "migrate_adapter"
  | "begin_migration"
  | "cancel_migration"
  | "rescue_token"
  | "set_total_deposit_cap"
  | "transfer_admin"
  | "accept_admin"
  | "set_operator"
  | "clear_operator"
  | "approve_adapter"
  | "revoke_adapter";

const ADMIN_FUNCTIONS = new Set<AdminActionType>([
  "set_admin",
  "set_paused",
  "set_adapter",
  "migrate_adapter",
  "begin_migration",
  "cancel_migration",
  "rescue_token",
  "set_total_deposit_cap",
  "transfer_admin",
  "accept_admin",
  "set_operator",
  "clear_operator",
  "approve_adapter",
  "revoke_adapter",
]);

function buildHorizonServer(network: StellarNetwork["network"]): {
  baseUrl: string;
} {
  const urls: Record<StellarNetwork["network"], string> = {
    mainnet: "https://horizon.stellar.org",
    testnet: "https://horizon-testnet.stellar.org",
    futurenet: "https://horizon-futurenet.stellar.org",
  };
  return { baseUrl: urls[network] };
}

export function decodeScVal(
  base64: string
): { switchName: string; value: unknown } | null {
  try {
    const scVal = xdr.ScVal.fromXDR(base64, "base64");
    const switchName = scVal.switch().name;
    switch (switchName) {
      case "scvAddress":
        return { switchName, value: Address.fromScVal(scVal).toString() };
      case "scvSymbol":
        return { switchName, value: scVal.sym().toString() };
      case "scvU64":
        return { switchName, value: scVal.u64().toString() };
      case "scvI128":
        return { switchName, value: String(scValToNative(scVal)) };
      case "scvBool":
        return { switchName, value: scVal.b() };
      case "scvString":
        return { switchName, value: scVal.str().toString() };
      default:
        return { switchName, value: null };
    }
  } catch {
    return null;
  }
}

export function summarizeAction(
  type: AdminActionType,
  params: Array<{ type: string; value: unknown }>
): string {
  switch (type) {
    case "set_admin": {
      const newAdmin = params[2]?.value;
      return typeof newAdmin === "string"
        ? `New admin set to ${newAdmin.slice(0, 8)}...${newAdmin.slice(-4)}`
        : "Admin address changed";
    }
    case "set_paused": {
      const paused =
        typeof params[2]?.value === "boolean"
          ? params[2].value
          : params[3]?.value;
      return typeof paused === "boolean"
        ? paused
          ? "Vault deposits paused"
          : "Vault deposits unpaused"
        : "Pause state toggled";
    }
    case "set_adapter": {
      const adapter = params[2]?.value;
      return typeof adapter === "string"
        ? `Adapter switched to ${adapter.slice(0, 8)}...${adapter.slice(-4)}`
        : "Adapter updated";
    }
    case "migrate_adapter": {
      const adapter =
        typeof params[3]?.value === "string"
          ? params[3].value
          : params[2]?.value;
      return typeof adapter === "string"
        ? `Migrated adapter to ${adapter.slice(0, 8)}...${adapter.slice(-4)}`
        : "Adapter migrated";
    }
    case "begin_migration": {
      const adapter =
        typeof params[3]?.value === "string"
          ? params[3].value
          : params[2]?.value;
      return typeof adapter === "string"
        ? `Migration cooldown started for ${adapter.slice(0, 8)}...${adapter.slice(-4)}`
        : "Migration cooldown started";
    }
    case "cancel_migration":
      return "Pending migration cancelled";
    case "rescue_token": {
      const token = params[2]?.value;
      const to = params[3]?.value;
      const amount = params[4]?.value;
      return typeof token === "string" &&
        typeof to === "string" &&
        (typeof amount === "string" || typeof amount === "number")
        ? `tokens rescued: ${amount} of ${token.slice(0, 8)}...${token.slice(-4)} sent to ${to.slice(0, 8)}...${to.slice(-4)}`
        : "tokens rescued";
    }
    case "set_total_deposit_cap": {
      const cap = params[2]?.value;
      return typeof cap === "string" || typeof cap === "number"
        ? `total deposit cap set to ${cap}`
        : "total deposit cap updated";
    }
    case "transfer_admin": {
      const nominee = params[2]?.value;
      return typeof nominee === "string"
        ? `Admin transfer nominated ${nominee.slice(0, 8)}...${nominee.slice(-4)}`
        : "Admin transfer initiated";
    }
    case "accept_admin": {
      return "Admin transfer accepted";
    }
    case "set_operator": {
      const operator = params[2]?.value;
      return typeof operator === "string"
        ? `Operator set to ${operator.slice(0, 8)}...${operator.slice(-4)}`
        : "Operator updated";
    }
    case "clear_operator": {
      return "Operator cleared";
    }
    case "approve_adapter": {
      const adapter = params[2]?.value;
      return typeof adapter === "string"
        ? `Approved adapter ${adapter.slice(0, 8)}...${adapter.slice(-4)}`
        : "Adapter approved";
    }
    case "revoke_adapter": {
      const adapter = params[2]?.value;
      return typeof adapter === "string"
        ? `Revoked adapter ${adapter.slice(0, 8)}...${adapter.slice(-4)}`
        : "Adapter revoked";
    }
  }
}

/**
 * Reads past admin actions for a vault contract by scanning Horizon
 * `invoke_host_function` operations. Each Soroban contract invocation records
 * the target contract address (parameters[0]) and function name (parameters[1])
 * as base64-encoded `ScVal` values, so we can filter client-side without any
 * contract-side event emission.
 *
 * This is the data source confirmed for issue #616: Horizon operations provide
 * a complete, queryable history of every `set_admin`, `set_paused`,
 * `set_adapter`, `migrate_adapter`, `transfer_admin`, and `accept_admin`
 * call made against the vault.
 */
export interface GetAdminActionHistoryOptions {
  limit?: number;
  maxPages?: number;
  /**
   * Timeout for a single Horizon page request. Defaults to 10 s.
   *
   * This bounds one page, not the whole scan: a scan of N pages can take up to
   * N x pageTimeoutMs, with `maxPages` (default 20) as the outer bound. Named
   * explicitly so it cannot be confused with a whole-scan budget.
   */
  pageTimeoutMs?: number;
  /**
   * Wall-clock budget for the whole scan, shared by every page request.
   * Horizon cannot filter by contract, so a scan that finds few matches would
   * otherwise keep paging until `maxPages`. Unbounded when omitted.
   */
  scanTimeoutMs?: number;
  /**
   * Opaque cursor from a previous page's `nextCursor`. The scan resumes
   * after the last operation that page examined. Throws
   * `InvalidAdminHistoryCursorError` before any request when malformed.
   */
  cursor?: string | null;
}

/** One page of admin actions and where the next page starts. */
export interface AdminActionHistoryPage {
  actions: AdminAction[];
  /** Opaque cursor for the next page, or null when the scan is exhausted. */
  nextCursor: string | null;
}

/** The caller passed a cursor that this module did not issue. */
export class InvalidAdminHistoryCursorError extends Error {
  constructor() {
    super("Invalid cursor");
    this.name = "InvalidAdminHistoryCursorError";
  }
}

// Horizon operation paging tokens are decimal strings; anything else cannot
// have come from `encodeCursor` and is never forwarded to Horizon.
const PAGING_TOKEN_PATTERN = /^\d{1,40}$/;

function encodeCursor(pagingToken: string): string {
  return Buffer.from(JSON.stringify({ p: pagingToken }), "utf8").toString(
    "base64url"
  );
}

function decodeCursor(cursor: string): string {
  let pagingToken: unknown;
  try {
    pagingToken = (
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
        p?: unknown;
      } | null
    )?.p;
  } catch {
    throw new InvalidAdminHistoryCursorError();
  }
  if (
    typeof pagingToken !== "string" ||
    !PAGING_TOKEN_PATTERN.test(pagingToken)
  ) {
    throw new InvalidAdminHistoryCursorError();
  }
  return pagingToken;
}

// Matches the other HTTP call sites in this package (keeper-state.ts,
// position-snapshots.ts, rate-sources.ts): without a bound, one hung Horizon
// request stalls the whole paged scan instead of failing fast.
const DEFAULT_HORIZON_PAGE_TIMEOUT_MS = 10_000;

export async function getAdminActionHistory(
  network: StellarNetwork,
  vaultContractId: string,
  options: GetAdminActionHistoryOptions = {}
): Promise<AdminAction[]> {
  return (await getAdminActionHistoryPage(network, vaultContractId, options))
    .actions;
}

/**
 * Like `getAdminActionHistory`, but also returns a `nextCursor` so a caller
 * can continue the scan. The cursor points at the last operation this call
 * examined, so a continuation neither repeats nor skips an action even when
 * the limit is reached part-way through a Horizon page.
 */
export async function getAdminActionHistoryPage(
  network: StellarNetwork,
  vaultContractId: string,
  options: GetAdminActionHistoryOptions = {}
): Promise<AdminActionHistoryPage> {
  const {
    limit = 50,
    maxPages = 20,
    pageTimeoutMs,
    scanTimeoutMs,
    cursor: startCursor,
  } = options;
  const pageTimeout = pageTimeoutMs ?? DEFAULT_HORIZON_PAGE_TIMEOUT_MS;
  const { baseUrl } = buildHorizonServer(network.network);
  const scanSignal =
    scanTimeoutMs === undefined
      ? undefined
      : AbortSignal.timeout(scanTimeoutMs);
  const actions: AdminAction[] = [];
  // Decoded before the first request: a malformed cursor must not reach Horizon.
  let cursor: string | undefined = startCursor
    ? decodeCursor(startCursor)
    : undefined;
  // Paging token of the last operation examined, and whether the scan ran out
  // of operations rather than stopping on a budget.
  let lastExamined: string | undefined = cursor;
  let exhausted = false;
  let pages = 0;

  while (actions.length < limit && pages < maxPages) {
    const url = new URL("/operations", baseUrl);
    url.searchParams.set("type", "invoke_host_function");
    url.searchParams.set("order", "desc");
    url.searchParams.set("limit", "200");
    if (cursor) url.searchParams.set("cursor", cursor);

    const pageSignal = AbortSignal.timeout(pageTimeout);
    const signal = scanSignal
      ? AbortSignal.any([scanSignal, pageSignal])
      : pageSignal;
    const response = await withRaceTimeout(
      () =>
        fetch(url.toString(), {
          // Belt and braces with the race below: this also frees the socket
          // rather than leaving a hung request running past the loop.
          signal,
        }),
      pageTimeout,
      "Horizon operations"
    );
    if (!response.ok) {
      throw new Error(`Horizon operations request failed: ${response.status}`);
    }
    const data = (await response.json()) as {
      _embedded: {
        records: Array<{
          id: string;
          paging_token: string;
          type: string;
          transaction_hash: string;
          created_at: string;
          source_account: string;
          parameters?: Array<{ type: string; value: string }>;
        }>;
      };
      _links: { next?: { href: string } };
    };

    const records = data._embedded?.records ?? [];
    if (records.length === 0) {
      exhausted = true;
      break;
    }
    let pageConsumed = true;
    for (const record of records) {
      if (actions.length >= limit) {
        pageConsumed = false;
        break;
      }
      lastExamined = record.paging_token;

      const params = record.parameters ?? [];
      if (params.length < 2) continue;

      const contractParam = decodeScVal(params[0]!.value);
      const functionParam = decodeScVal(params[1]!.value);

      if (
        contractParam?.switchName === "scvAddress" &&
        functionParam?.switchName === "scvSymbol"
      ) {
        const contractId = contractParam.value as string;
        const functionName = functionParam.value as string;

        if (
          contractId.toLowerCase() === vaultContractId.toLowerCase() &&
          ADMIN_FUNCTIONS.has(functionName as AdminActionType)
        ) {
          const decodedParams = params.map((p) => {
            const decoded = decodeScVal(p.value);
            return { type: p.type, value: decoded?.value ?? p.value };
          });

          actions.push({
            id: record.id,
            type: functionName as AdminActionType,
            timestamp: record.created_at,
            transactionHash: record.transaction_hash,
            sourceAccount: record.source_account,
            summary: summarizeAction(
              functionName as AdminActionType,
              decodedParams
            ),
            details: {
              contractId,
              functionName,
              parameters: decodedParams,
            },
          });
        }
      }
    }

    pages++;
    const nextLink = data._links?.next?.href;
    if (!nextLink) {
      exhausted = pageConsumed;
      break;
    }
    const nextUrl = new URL(nextLink, baseUrl);
    cursor = nextUrl.searchParams.get("cursor") ?? undefined;
  }

  return {
    actions,
    nextCursor:
      exhausted || lastExamined === undefined
        ? null
        : encodeCursor(lastExamined),
  };
}

/* ───────────────────────────────────────────────────────────────────────────
 * RPC getEvents admin history (issue #697)
 * Reads vault admin actions from Soroban RPC `getEvents` — filtering
 * server-side by contract ID and the `admin` topic emitted by the vault
 * contract. This scales to mainnet because the RPC filters on the server.
 * Types are prefixed with `Rpc` to avoid colliding with the Horizon types
 * above.
 * ──────────────────────────────────────────────────────────────────────── */

export type RpcAdminActionType =
  | "paused"
  | "transfer"
  | "accept"
  | "adapter"
  | "migrate"
  | "mig_begin"
  | "op_set"
  | "adpt_appr"
  | "adpt_rev"
  | "mig_canc"
  | "rescue"
  | "cap";

export interface RpcAdminAction {
  /** The kind of admin action recorded on-chain. */
  action: RpcAdminActionType;
  /** Ledger sequence at which the event was emitted. */
  ledgerSequence: number;
  /** Approximate wall-clock time if the RPC response includes it. */
  timestamp?: Date;
  /** Hash of the transaction that emitted the event, when the RPC reports it. */
  txHash?: string;
  /** Position of the event within its transaction, parsed from the RPC event id. */
  eventIndex?: number;
  /** Topic-parsed payload. */
  payload: RpcAdminActionPayload;
}

export type RpcAdminActionPayload =
  | { paused: boolean }
  | { newAdmin: string }
  | { newAdapter: string }
  | { oldAdapter: string; newAdapter: string }
  | { newAdapter: string; earliestLedger: number }
  | { operator: string | null }
  | { adapter: string }
  | { token: string; to: string; amount: string }
  | { cap: string }
  | { cancelledAdapter: string };

export interface RpcAdminHistoryOptions {
  /** First ledger to scan. Defaults to 0 (genesis). Ignored when `cursor` is set. */
  startLedger?: number;
  /** Maximum events to fetch in one request. Defaults to 200. */
  limit?: number;
  /** Cursor for pagination. Mutually exclusive with `startLedger`. */
  cursor?: string;
}

/**
 * Base64 XDR of `ScVal::Symbol("admin")`, the top-level topic the vault
 * attaches to every admin-action event.
 *
 * Derived from the SDK at module load rather than hardcoded so the wire
 * encoding can never drift from the library that decodes it:
 * `xdr.ScVal.scvSymbol("admin").toXDR("base64") === "AAAADwAAAAVhZG1pbgAAAA=="`.
 */
const ADMIN_TOPIC_XDR: string = xdr.ScVal.scvSymbol("admin").toXDR("base64");

const ADMIN_EVENT_SCHEMA_VERSION = 1;

/**
 * Reads vault admin actions from RPC `getEvents` instead of paging through
 * Horizon's global invocation history.
 *
 * Filters to the vault contract and the top-level `admin` topic, then
 * parses each event into a typed {@link RpcAdminAction}. This scales to mainnet
 * because the RPC filters server-side by contract ID and topic.
 */
export async function getRpcAdminHistory(
  rpcUrl: string,
  vaultContractId: string,
  options: RpcAdminHistoryOptions = {}
): Promise<{ actions: RpcAdminAction[]; nextCursor?: string }> {
  const server = new rpc.Server(rpcUrl);
  const limit = options.limit ?? 200;

  // Soroban RPC's getEvents topic filter matches an event's topic array by
  // exact segment count; a shorter filter does not match a longer one. Query
  // both the legacy (admin, <action>) shape and the versioned
  // (admin, <action>, <schema_version>) shape so pre-upgrade history remains
  // visible alongside new events.
  const filters: rpc.Api.EventFilter[] = [
    {
      type: "contract",
      contractIds: [vaultContractId],
      topics: [[ADMIN_TOPIC_XDR, "*"]],
    },
    {
      type: "contract",
      contractIds: [vaultContractId],
      topics: [[ADMIN_TOPIC_XDR, "*", "*"]],
    },
  ];

  // `GetEventsRequest` is a discriminated union: a request is either a ledger
  // range or a cursor continuation, never both.
  const response = options.cursor
    ? await server.getEvents({ filters, cursor: options.cursor, limit })
    : await server.getEvents({
        filters,
        startLedger: options.startLedger ?? 0,
        limit,
      });

  const actions: RpcAdminAction[] = [];
  const skippedVersions = new Map<number, number>();
  for (const event of response.events ?? []) {
    const parsed = parseAdminEvent(event);
    if (parsed) {
      actions.push(parsed);
      continue;
    }

    const schema = readSchemaStatus(event);
    if (!schema.supported && schema.version !== null) {
      skippedVersions.set(
        schema.version,
        (skippedVersions.get(schema.version) ?? 0) + 1
      );
    }
  }

  for (const [version, count] of skippedVersions) {
    console.warn(
      `[admin-history] skipped ${count} admin event${count === 1 ? "" : "s"} with unsupported schema version ${version}`,
      { version, count }
    );
  }

  return { actions, nextCursor: response.cursor };
}

/**
 * Converts one RPC event into an {@link RpcAdminAction}, or `null` when the
 * event is not a recognised admin action.
 *
 * The vault emits `(admin, <action>)` legacy topics or
 * `(admin, <action>, <schema_version>)` versioned topics, so `topic[0]` is the
 * constant `admin` symbol and `topic[1]` carries the action. The event value
 * is already a decoded `xdr.ScVal`, so no base64 round-trip is needed.
 */
function parseAdminEvent(event: rpc.Api.EventResponse): RpcAdminAction | null {
  if (!readSchemaStatus(event).supported) return null;

  const action = parseTopicAction(event.topic[1]);
  if (!action) return null;

  // `timestamp` is spread conditionally: with `exactOptionalPropertyTypes` an
  // optional property may not be assigned an explicit `undefined`.
  const base: Omit<RpcAdminAction, "payload"> = {
    action,
    ledgerSequence: event.ledger,
    ...(event.txHash ? { txHash: event.txHash } : {}),
    ...(parseEventIndex(event.id) !== undefined
      ? { eventIndex: parseEventIndex(event.id) as number }
      : {}),
    ...(event.ledgerClosedAt
      ? { timestamp: new Date(event.ledgerClosedAt) }
      : {}),
  };

  const value = event.value;
  switch (action) {
    case "paused": {
      if (value.switch().name !== "scvBool") return null;
      return { ...base, payload: { paused: value.b() } };
    }
    case "transfer":
    case "accept": {
      const newAdmin = parseScValAddress(value);
      return newAdmin ? { ...base, payload: { newAdmin } } : null;
    }
    case "adapter": {
      const newAdapter = parseScValAddress(value);
      return newAdapter ? { ...base, payload: { newAdapter } } : null;
    }
    case "migrate": {
      // The value is a two-element vec: (old_adapter, new_adapter).
      if (value.switch().name !== "scvVec") return null;
      const items = value.vec();
      if (!items || items.length < 2) return null;
      const oldAdapter = parseScValAddress(items[0]!);
      const newAdapter = parseScValAddress(items[1]!);
      if (!oldAdapter || !newAdapter) return null;
      return { ...base, payload: { oldAdapter, newAdapter } };
    }
    case "mig_begin": {
      // The value is a two-element vec: (new_adapter, earliest_ledger).
      if (value.switch().name !== "scvVec") return null;
      const items = value.vec();
      if (!items || items.length < 2) return null;
      const newAdapter = parseScValAddress(items[0]!);
      const earliestLedgerVal = items[1]!;
      let earliestLedger: number | null = null;
      if (earliestLedgerVal.switch().name === "scvU32") {
        earliestLedger = earliestLedgerVal.u32();
      } else if (earliestLedgerVal.switch().name === "scvU64") {
        earliestLedger = Number(earliestLedgerVal.u64().toString());
      }
      if (!newAdapter || earliestLedger === null) return null;
      return { ...base, payload: { newAdapter, earliestLedger } };
    }
    case "op_set": {
      if (value.switch().name === "scvVoid") {
        return { ...base, payload: { operator: null } };
      }
      const operator = parseScValAddress(value);
      return operator ? { ...base, payload: { operator } } : null;
    }
    case "adpt_appr":
    case "adpt_rev": {
      const adapter = parseScValAddress(value);
      return adapter ? { ...base, payload: { adapter } } : null;
    }
    case "mig_canc": {
      const cancelledAdapter = parseScValAddress(value);
      if (!cancelledAdapter) return null;
      return { ...base, payload: { cancelledAdapter } };
    }
    case "cap": {
      const cap = parseScValIntegerString(value);
      if (cap === null) return null;
      return { ...base, payload: { cap } };
    }
    case "rescue": {
      // The value is a three-element vec: (token, to, amount).
      if (value.switch().name !== "scvVec") return null;
      const items = value.vec();
      if (!items || items.length < 3) return null;
      const token = parseScValAddress(items[0]!);
      const to = parseScValAddress(items[1]!);
      const amount = parseScValIntegerString(items[2]!);
      if (!token || !to || amount === null) return null;
      return { ...base, payload: { token, to, amount } };
    }
  }
}

function parseScValIntegerString(val: xdr.ScVal): string | null {
  switch (val.switch().name) {
    case "scvI128":
    case "scvU128":
    case "scvI64":
    case "scvU64":
    case "scvI32":
    case "scvU32": {
      const native = scValToNative(val);
      return typeof native === "bigint" || typeof native === "number"
        ? native.toString()
        : null;
    }
    default:
      return null;
  }
}

/** RPC event ids end in `-<index>`, the event's position within its transaction. */
function parseEventIndex(id: string | undefined): number | undefined {
  const match = /-(\d+)$/.exec(id ?? "");
  return match ? Number(match[1]) : undefined;
}

type EventSchemaStatus =
  { supported: true } | { supported: false; version: number | null };

function readSchemaStatus(event: rpc.Api.EventResponse): EventSchemaStatus {
  // Legacy events have no version segment. Versioned events must carry the
  // one schema this reader knows how to decode; unknown versions are skipped
  // rather than interpreted using v1 field positions.
  if (event.topic.length === 2) return { supported: true };
  if (event.topic.length !== 3) return { supported: false, version: null };

  const versionTopic = event.topic[2];
  if (!versionTopic || versionTopic.switch().name !== "scvU32") {
    return { supported: false, version: null };
  }

  const version = versionTopic.u32();
  return version === ADMIN_EVENT_SCHEMA_VERSION
    ? { supported: true }
    : { supported: false, version };
}

/**
 * Reads the action symbol out of `topic[1]`. Accessing a mismatched arm on an
 * `xdr.ScVal` throws, so the switch is checked before reading.
 */
function parseTopicAction(
  topic: xdr.ScVal | undefined
): RpcAdminActionType | null {
  if (!topic || topic.switch().name !== "scvSymbol") return null;

  const symbol = topic.sym().toString();
  switch (symbol) {
    case "paused":
    case "transfer":
    case "accept":
    case "adapter":
    case "migrate":
    case "mig_begin":
    case "op_set":
    case "adpt_appr":
    case "adpt_rev":
    case "mig_canc":
    case "rescue":
    case "cap":
      return symbol;
    default:
      return null;
  }
}

/**
 * Decodes an `ScVal` holding a contract or account `Address` into its strkey
 * form. Mirrors the `Address.fromScVal` decoding used by {@link decodeScVal}.
 */
function parseScValAddress(val: xdr.ScVal): string | null {
  if (val.switch().name !== "scvAddress") return null;
  try {
    return Address.fromScVal(val).toString();
  } catch {
    return null;
  }
}
