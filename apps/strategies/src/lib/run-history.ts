import {
  FixedPointDecimal,
  KNOWN_ASSET_SYMBOLS,
  MARKET_REGIMES,
  parseScenario,
  ScenarioValidationError,
  serializeSnapshots,
} from "@meridian/strategies";
import type {
  AssetSymbol,
  BacktestResult,
  BacktestSnapshot,
  MarketRegime,
  Position,
  Scenario,
  VenuePosition,
} from "@meridian/strategies";
import {
  parseRunRiskMetrics,
  runRiskMetrics,
  serializeRunRiskMetrics,
} from "./risk-series";
import type { RunRiskMetrics } from "./risk-series";
import type { AssetMarketModel, ScenarioRun } from "./scenario-run";

/** Keep the 50 most recent completed simulation runs in browser storage. */
export const MAX_RUN_HISTORY = 50;
/** Downsample stored snapshots to at most 500 points for large runs. */
export const MAX_STORED_SNAPSHOTS = 500;
export const RUN_HISTORY_STORAGE_KEY = "meridian.strategies.run-history.v1";
export const RUN_HISTORY_EXPORT_FORMAT = "meridian-run-history";
export const RUN_HISTORY_EXPORT_VERSION = 1;
export const MAX_RUN_HISTORY_IMPORT_BYTES = 5 * 1024 * 1024;
/** Version of the stored envelope; each record carries its own version. */
export const RUN_HISTORY_VERSION = 1;
/**
 * Version 1 records stored one flat market model and three risk metrics
 * measured differently from the risk panel. They are still read, with the
 * market applied to every asset and the metrics recomputed on load.
 */
const LEGACY_RECORD_VERSION = 1;
/** Version 2 records stored one flat market model. They are still read. */
const FLAT_MARKET_RECORD_VERSION = 2;
/** Version 3 records store a market model for each asset. */
export const RUN_RECORD_VERSION = 3;
const FIXED_POINT_PATTERN = /^-?\d+(?:\.\d{1,7})?$/;
const KNOWN_ASSETS = new Set<string>(KNOWN_ASSET_SYMBOLS);

export interface RunRecord {
  readonly version: typeof RUN_RECORD_VERSION;
  readonly id: string;
  readonly createdAt: string;
  readonly scenario: Scenario;
  readonly market: ScenarioRun["market"];
  readonly result: BacktestResult;
  readonly riskMetrics: RunRiskMetrics;
  readonly snapshotsDownsampled: boolean;
}

export interface SerializedRunRecord {
  readonly version: number;
  readonly id: string;
  readonly createdAt: string;
  readonly scenario: unknown;
  readonly market: unknown;
  readonly result: unknown;
  readonly riskMetrics: unknown;
  readonly snapshotsDownsampled: boolean;
}

export interface SaveRunHistoryResult {
  readonly records: readonly RunRecord[];
  readonly evicted: number;
}

export interface RunHistoryExportEnvelope {
  readonly format: typeof RUN_HISTORY_EXPORT_FORMAT;
  readonly version: typeof RUN_HISTORY_EXPORT_VERSION;
  readonly records: readonly SerializedRunRecord[];
}

export type RunHistoryImportErrorCode =
  "too-large" | "invalid-json" | "invalid-format" | "unsupported-version";

export class RunHistoryImportError extends Error {
  readonly code: RunHistoryImportErrorCode;

  constructor(code: RunHistoryImportErrorCode, message: string) {
    super(message);
    this.name = "RunHistoryImportError";
    this.code = code;
  }
}

export interface RunHistoryImportResult {
  readonly records: readonly RunRecord[];
  readonly imported: number;
  readonly skippedInvalid: number;
  readonly skippedDuplicate: number;
}

export interface LoadedRunHistory {
  readonly records: readonly RunRecord[];
  readonly dropped: boolean;
}

let fallbackId = 0;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFixedPoint(value: unknown): value is string {
  return typeof value === "string" && FIXED_POINT_PATTERN.test(value);
}

function isAssetSymbol(value: unknown): value is AssetSymbol {
  return typeof value === "string" && KNOWN_ASSETS.has(value);
}

function isAssetMarketModel(value: unknown): value is AssetMarketModel {
  return (
    isObject(value) &&
    isFixedPoint(value.startPrice) &&
    isFixedPoint(value.drift) &&
    isFixedPoint(value.volatility)
  );
}

function isMarket(value: unknown): value is ScenarioRun["market"] {
  if (
    !isObject(value) ||
    typeof value.regime !== "string" ||
    !(MARKET_REGIMES as readonly string[]).includes(value.regime) ||
    !isFixedPoint(value.cashRateAnnual) ||
    !isObject(value.assets)
  ) {
    return false;
  }
  const assets = value.assets;
  return KNOWN_ASSET_SYMBOLS.every((asset) =>
    isAssetMarketModel(assets[asset])
  );
}

interface FlatMarket {
  readonly regime: MarketRegime;
  readonly startPrice: string;
  readonly drift: string;
  readonly volatility: string;
  readonly cashRateAnnual: string;
}

function isFlatMarket(value: unknown): value is FlatMarket {
  return (
    isObject(value) &&
    typeof value.regime === "string" &&
    (MARKET_REGIMES as readonly string[]).includes(value.regime) &&
    isFixedPoint(value.startPrice) &&
    isFixedPoint(value.drift) &&
    isFixedPoint(value.volatility) &&
    isFixedPoint(value.cashRateAnnual)
  );
}

function migrateFlatMarket(market: FlatMarket): ScenarioRun["market"] {
  const model: AssetMarketModel = {
    startPrice: market.startPrice,
    drift: market.drift,
    volatility: market.volatility,
  };
  const assets = Object.fromEntries(
    KNOWN_ASSET_SYMBOLS.map((asset) => [asset, { ...model }])
  ) as Record<AssetSymbol, AssetMarketModel>;
  return {
    regime: market.regime,
    cashRateAnnual: market.cashRateAnnual,
    assets,
  };
}

function hydrateSnapshots(serialized: unknown): readonly BacktestSnapshot[] {
  if (typeof serialized !== "string") {
    throw new TypeError("run snapshots must be serialized JSON");
  }
  const parsed: unknown = JSON.parse(serialized);
  if (!Array.isArray(parsed)) {
    throw new TypeError("run snapshots must be an array");
  }
  return parsed.map((item): BacktestSnapshot => {
    if (
      !isObject(item) ||
      typeof item.index !== "number" ||
      !Number.isInteger(item.index) ||
      typeof item.timestamp !== "number" ||
      !Number.isFinite(item.timestamp) ||
      !isFixedPoint(item.cash) ||
      !isFixedPoint(item.value) ||
      !Array.isArray(item.positions)
    ) {
      throw new TypeError("invalid run snapshot");
    }

    const positions = item.positions.map((position): Position => {
      if (
        !isObject(position) ||
        !isAssetSymbol(position.asset) ||
        !isFixedPoint(position.size) ||
        !isFixedPoint(position.basis)
      ) {
        throw new TypeError("invalid snapshot position");
      }
      return {
        asset: position.asset,
        ...(typeof position.memberId === "string"
          ? { memberId: position.memberId }
          : {}),
        size: FixedPointDecimal.fromString(position.size),
        basis: FixedPointDecimal.fromString(position.basis),
      };
    });

    let venues: VenuePosition[] | undefined;
    if (item.venues !== undefined) {
      if (!Array.isArray(item.venues)) {
        throw new TypeError("invalid snapshot venues");
      }
      venues = item.venues.map((venue): VenuePosition => {
        if (
          !isObject(venue) ||
          typeof venue.venueId !== "string" ||
          !isAssetSymbol(venue.asset) ||
          !isFixedPoint(venue.deployedPrincipal) ||
          !isFixedPoint(venue.accruedYield)
        ) {
          throw new TypeError("invalid snapshot venue");
        }
        return {
          venueId: venue.venueId,
          asset: venue.asset,
          ...(typeof venue.memberId === "string"
            ? { memberId: venue.memberId }
            : {}),
          deployedPrincipal: FixedPointDecimal.fromString(
            venue.deployedPrincipal
          ),
          accruedYield: FixedPointDecimal.fromString(venue.accruedYield),
        };
      });
    }

    return {
      index: item.index,
      timestamp: item.timestamp,
      cash: FixedPointDecimal.fromString(item.cash),
      positions,
      ...(venues && venues.length > 0 ? { venues } : {}),
      value: FixedPointDecimal.fromString(item.value),
    };
  });
}

function isReadableVersion(version: unknown): boolean {
  return (
    version === RUN_RECORD_VERSION ||
    version === FLAT_MARKET_RECORD_VERSION ||
    version === LEGACY_RECORD_VERSION
  );
}

export function deserializeRecord(value: unknown): RunRecord | null {
  if (!isObject(value) || !isReadableVersion(value.version)) return null;

  let market: ScenarioRun["market"];
  if (value.version === RUN_RECORD_VERSION) {
    if (!isMarket(value.market)) return null;
    market = value.market;
  } else {
    if (!isFlatMarket(value.market)) return null;
    market = migrateFlatMarket(value.market);
  }

  if (
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    typeof value.createdAt !== "string" ||
    !Number.isFinite(Date.parse(value.createdAt)) ||
    !isObject(value.result)
  ) {
    return null;
  }

  // Records saved before the flag existed were never downsampled, so an
  // absent flag reads as false rather than dropping the record.
  let snapshotsDownsampled = false;
  if (
    value.version !== LEGACY_RECORD_VERSION &&
    value.snapshotsDownsampled !== undefined
  ) {
    if (typeof value.snapshotsDownsampled !== "boolean") {
      return null;
    }
    snapshotsDownsampled = value.snapshotsDownsampled;
  }

  let scenario: Scenario;
  let snapshots: readonly BacktestSnapshot[];
  try {
    scenario = parseScenario(value.scenario);
    snapshots = hydrateSnapshots(value.result.snapshots);
  } catch (error) {
    if (
      error instanceof TypeError ||
      error instanceof SyntaxError ||
      error instanceof ScenarioValidationError
    ) {
      return null;
    }
    throw error;
  }

  const result = value.result;
  if (
    typeof result.strategyName !== "string" ||
    !isFixedPoint(result.initialCash) ||
    !isFixedPoint(result.finalValue) ||
    !isFixedPoint(result.strategyEquity) ||
    !isFixedPoint(result.totalInterest) ||
    !isFixedPoint(result.totalFunding) ||
    !isFixedPoint(result.totalFees)
  ) {
    return null;
  }

  const hydrated: BacktestResult = {
    strategyName: result.strategyName,
    initialCash: FixedPointDecimal.fromString(result.initialCash),
    snapshots,
    finalValue: FixedPointDecimal.fromString(result.finalValue),
    strategyEquity: FixedPointDecimal.fromString(result.strategyEquity),
    totalInterest: FixedPointDecimal.fromString(result.totalInterest),
    totalFunding: FixedPointDecimal.fromString(result.totalFunding),
    totalFees: FixedPointDecimal.fromString(result.totalFees),
  };
  const riskMetrics =
    value.version === LEGACY_RECORD_VERSION
      ? runRiskMetrics({ scenario, result: hydrated })
      : parseRunRiskMetrics(value.riskMetrics);
  if (riskMetrics === null || riskMetrics.step !== scenario.window.step) {
    return null;
  }

  return {
    version: RUN_RECORD_VERSION,
    id: value.id,
    createdAt: value.createdAt,
    scenario,
    market,
    result: hydrated,
    riskMetrics,
    snapshotsDownsampled,
  };
}

export function serializeRecord(record: RunRecord): SerializedRunRecord {
  return {
    version: RUN_RECORD_VERSION,
    id: record.id,
    createdAt: record.createdAt,
    scenario: record.scenario,
    market: record.market,
    result: {
      strategyName: record.result.strategyName,
      initialCash: record.result.initialCash.toString(),
      snapshots: serializeSnapshots(record.result.snapshots),
      finalValue: record.result.finalValue.toString(),
      strategyEquity: record.result.strategyEquity.toString(),
      totalInterest: record.result.totalInterest.toString(),
      totalFunding: record.result.totalFunding.toString(),
      totalFees: record.result.totalFees.toString(),
    },
    riskMetrics: serializeRunRiskMetrics(record.riskMetrics),
    snapshotsDownsampled: record.snapshotsDownsampled,
  };
}

function newestFirst(records: readonly RunRecord[]): RunRecord[] {
  return records
    .map((record, index) => ({ record, index }))
    .sort(
      (left, right) =>
        Date.parse(right.record.createdAt) -
          Date.parse(left.record.createdAt) || right.index - left.index
    )
    .map(({ record }) => record);
}

function isQuotaError(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === "QuotaExceededError" ||
      error.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      error.code === 22 ||
      error.code === 1014)
  );
}

/**
 * Records a newer build wrote with a version this build cannot read. They are
 * carried through a save untouched, so an older tab never deletes them.
 */
function unsupportedStoredRecords(storage: Storage): unknown[] {
  const stored = storage.getItem(RUN_HISTORY_STORAGE_KEY);
  if (stored === null) return [];
  try {
    const envelope: unknown = JSON.parse(stored);
    if (
      !isObject(envelope) ||
      envelope.version !== RUN_HISTORY_VERSION ||
      !Array.isArray(envelope.records)
    ) {
      return [];
    }
    return envelope.records.filter(
      (record) =>
        isObject(record) &&
        typeof record.version === "number" &&
        !isReadableVersion(record.version)
    );
  } catch (error) {
    if (error instanceof SyntaxError) return [];
    throw error;
  }
}

/**
 * Re-reads storage and merges by id before writing: the union of stored and
 * in-memory records, minus ids deleted in this tab, newest first and capped.
 * When the browser rejects the write for lack of space, the oldest record is
 * evicted and the write retried, so a finished run never throws.
 */
function persist(
  records: readonly RunRecord[],
  storage: Storage,
  deletedIds: ReadonlySet<string> = new Set()
): SaveRunHistoryResult {
  const preserved = unsupportedStoredRecords(storage);
  const storedRecords = loadRunHistory(storage).records;
  const byId = new Map<string, RunRecord>();
  for (const record of storedRecords) {
    if (!deletedIds.has(record.id)) {
      byId.set(record.id, record);
    }
  }
  for (const record of records) {
    if (!deletedIds.has(record.id)) {
      byId.set(record.id, record);
    }
  }

  let kept = newestFirst(Array.from(byId.values())).slice(0, MAX_RUN_HISTORY);
  const candidateCount = kept.length;
  for (;;) {
    try {
      storage.setItem(
        RUN_HISTORY_STORAGE_KEY,
        JSON.stringify({
          version: RUN_HISTORY_VERSION,
          records: [...kept.map(serializeRecord), ...preserved],
        })
      );
      return {
        records: kept,
        evicted: candidateCount - kept.length,
      };
    } catch (error) {
      if (!isQuotaError(error)) throw error;
      if (kept.length === 0) {
        return {
          records: kept,
          evicted: candidateCount,
        };
      }
      kept = kept.slice(0, -1);
    }
  }
}

export function loadRunHistory(
  storage: Storage = window.localStorage
): LoadedRunHistory {
  const stored = storage.getItem(RUN_HISTORY_STORAGE_KEY);
  if (stored === null) return { records: [], dropped: false };

  // Anything this build cannot read is skipped and left in storage, so a
  // history written by a newer build is not deleted by an older tab.
  let envelope: unknown;
  try {
    envelope = JSON.parse(stored);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { records: [], dropped: true };
  }

  if (
    !isObject(envelope) ||
    envelope.version !== RUN_HISTORY_VERSION ||
    !Array.isArray(envelope.records)
  ) {
    return { records: [], dropped: true };
  }

  let dropped = false;
  const records: RunRecord[] = [];
  for (const candidate of envelope.records) {
    const record = deserializeRecord(candidate);
    if (record === null) {
      dropped = true;
    } else {
      records.push(record);
    }
  }
  const recent = newestFirst(records).slice(0, MAX_RUN_HISTORY);
  return { records: recent, dropped };
}

function makeId(createdAt: string): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  fallbackId += 1;
  return `run-${Date.parse(createdAt)}-${fallbackId}`;
}

function downsampleSnapshots(
  snapshots: readonly BacktestSnapshot[],
  maxPoints = MAX_STORED_SNAPSHOTS
): readonly BacktestSnapshot[] {
  if (snapshots.length <= maxPoints) return snapshots;
  const result: BacktestSnapshot[] = [];
  const lastIndex = snapshots.length - 1;
  for (let i = 0; i < maxPoints; i += 1) {
    const sourceIndex = Math.round((i * lastIndex) / (maxPoints - 1));
    const snapshot = snapshots[sourceIndex];
    if (snapshot) {
      result.push(snapshot);
    }
  }
  return result;
}

export function createRunRecord(
  run: ScenarioRun,
  createdAt = new Date()
): RunRecord {
  const timestamp = createdAt.toISOString();
  const snapshotsDownsampled =
    run.result.snapshots.length > MAX_STORED_SNAPSHOTS;
  const snapshots = snapshotsDownsampled
    ? downsampleSnapshots(run.result.snapshots)
    : run.result.snapshots;
  return {
    version: RUN_RECORD_VERSION,
    id: makeId(timestamp),
    createdAt: timestamp,
    scenario: run.scenario,
    market: run.market,
    result: snapshotsDownsampled ? { ...run.result, snapshots } : run.result,
    riskMetrics: runRiskMetrics(run),
    snapshotsDownsampled,
  };
}

export function saveRunHistory(
  records: readonly RunRecord[],
  storage: Storage = window.localStorage
): SaveRunHistoryResult {
  return persist(records, storage);
}

export function deleteRunHistoryRecord(
  records: readonly RunRecord[],
  id: string,
  storage: Storage = window.localStorage
): readonly RunRecord[] {
  return persist(
    records.filter((record) => record.id !== id),
    storage,
    new Set([id])
  ).records;
}

export function estimateRunHistoryBytes(records: readonly RunRecord[]): number {
  return JSON.stringify({
    version: RUN_HISTORY_VERSION,
    records: records.map(serializeRecord),
  }).length;
}

export function clearRunHistory(storage: Storage = window.localStorage): void {
  storage.removeItem(RUN_HISTORY_STORAGE_KEY);
}

export function serializeRunRecord(record: RunRecord): SerializedRunRecord {
  return serializeRecord(record);
}

export function parseRunRecord(value: unknown): RunRecord | null {
  return deserializeRecord(value);
}

export function exportRunRecords(records: readonly RunRecord[]): string {
  const envelope: RunHistoryExportEnvelope = {
    format: RUN_HISTORY_EXPORT_FORMAT,
    version: RUN_HISTORY_EXPORT_VERSION,
    records: records.map(serializeRunRecord),
  };
  return JSON.stringify(envelope, null, 2);
}

export function runHistoryExportFilename(now = new Date()): string {
  return `meridian-runs-${now.toISOString().slice(0, 10)}.json`;
}

export function singleRunExportFilename(id: string): string {
  const safeId = id.replace(/[^a-zA-Z0-9._-]/g, "_");
  return `meridian-run-${safeId}.json`;
}

export function importRunRecords(
  text: string,
  existing: readonly RunRecord[],
  storage: Storage = window.localStorage
): RunHistoryImportResult {
  const byteLength = new TextEncoder().encode(text).byteLength;
  if (byteLength > MAX_RUN_HISTORY_IMPORT_BYTES) {
    throw new RunHistoryImportError(
      "too-large",
      "Import file exceeds the 5 MB limit."
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new RunHistoryImportError(
        "invalid-json",
        "Import file is not valid JSON."
      );
    }
    throw error;
  }

  if (!isObject(parsed) || parsed.format !== RUN_HISTORY_EXPORT_FORMAT) {
    throw new RunHistoryImportError(
      "invalid-format",
      `Unsupported import format: expected "${RUN_HISTORY_EXPORT_FORMAT}".`
    );
  }

  if (parsed.version !== RUN_HISTORY_EXPORT_VERSION) {
    throw new RunHistoryImportError(
      "unsupported-version",
      `Unsupported import version: ${String(parsed.version)}.`
    );
  }

  if (!Array.isArray(parsed.records)) {
    throw new RunHistoryImportError(
      "invalid-format",
      "Import file is missing a records array."
    );
  }

  const seenIds = new Set(existing.map((record) => record.id));
  const importedRecords: RunRecord[] = [];
  let skippedInvalid = 0;
  let skippedDuplicate = 0;

  for (const candidate of parsed.records) {
    const record = parseRunRecord(candidate);
    if (record === null) {
      skippedInvalid += 1;
      continue;
    }
    if (seenIds.has(record.id)) {
      skippedDuplicate += 1;
      continue;
    }
    seenIds.add(record.id);
    importedRecords.push(record);
  }

  if (importedRecords.length === 0) {
    return {
      records: existing,
      imported: 0,
      skippedInvalid,
      skippedDuplicate,
    };
  }

  const { records } = saveRunHistory(
    [...importedRecords, ...existing],
    storage
  );
  return {
    records,
    imported: importedRecords.length,
    skippedInvalid,
    skippedDuplicate,
  };
}

export function toScenarioRun(record: RunRecord): ScenarioRun {
  return {
    scenario: record.scenario,
    market: record.market,
    result: record.result,
  };
}

/** Storage key for valuation snapshots, alongside run history. */
export const VALUATION_SNAPSHOT_STORAGE_KEY =
  "meridian.strategies.valuation-snapshots.v1";
/** Version of the stored snapshot envelope; each snapshot carries its own. */
const VALUATION_SNAPSHOT_ENVELOPE_VERSION = 1;
const VALUATION_SNAPSHOT_VERSION = 1;

export interface ValuationSnapshot {
  readonly version: typeof VALUATION_SNAPSHOT_VERSION;
  readonly runId: string;
  readonly timestamp: string;
  /** Value of the run per unit (asset symbol or "cash") at snapshot time. */
  readonly values: Readonly<Record<string, string>>;
  /** Price table used to compute the values, keyed by asset symbol. */
  readonly prices: Readonly<Record<string, string>>;
}

export interface SerializedValuationSnapshot {
  readonly version: number;
  readonly runId: string;
  readonly timestamp: string;
  readonly values: unknown;
  readonly prices: unknown;
}

function isFixedPointTable(value: unknown): value is Record<string, string> {
  if (!isObject(value)) return false;
  return Object.values(value).every((entry) => isFixedPoint(entry));
}

export function parseValuationSnapshot(
  value: unknown
): ValuationSnapshot | null {
  if (!isObject(value) || value.version !== VALUATION_SNAPSHOT_VERSION) {
    return null;
  }
  if (
    typeof value.runId !== "string" ||
    value.runId.length === 0 ||
    typeof value.timestamp !== "string" ||
    !Number.isFinite(Date.parse(value.timestamp)) ||
    !isFixedPointTable(value.values) ||
    !isFixedPointTable(value.prices)
  ) {
    return null;
  }
  return {
    version: VALUATION_SNAPSHOT_VERSION,
    runId: value.runId,
    timestamp: value.timestamp,
    values: { ...value.values },
    prices: { ...value.prices },
  };
}

function serializeValuationSnapshot(
  snapshot: ValuationSnapshot
): SerializedValuationSnapshot {
  return {
    version: VALUATION_SNAPSHOT_VERSION,
    runId: snapshot.runId,
    timestamp: snapshot.timestamp,
    values: snapshot.values,
    prices: snapshot.prices,
  };
}

function snapshotKey(runId: string, timestamp: string): string {
  return `${runId}\u0000${timestamp}`;
}

/**
 * Reads the stored snapshot envelope. Unreadable or unsupported entries are
 * returned separately so they are carried through a save untouched and an
 * older tab never deletes data written by a newer build.
 */
function readSnapshotEnvelope(storage: Storage): {
  snapshots: ValuationSnapshot[];
  preserved: unknown[];
} {
  const stored = storage.getItem(VALUATION_SNAPSHOT_STORAGE_KEY);
  if (stored === null) return { snapshots: [], preserved: [] };
  let envelope: unknown;
  try {
    envelope = JSON.parse(stored);
  } catch (error) {
    if (error instanceof SyntaxError) return { snapshots: [], preserved: [] };
    throw error;
  }
  if (
    !isObject(envelope) ||
    envelope.version !== VALUATION_SNAPSHOT_ENVELOPE_VERSION ||
    !Array.isArray(envelope.snapshots)
  ) {
    return { snapshots: [], preserved: [] };
  }
  const snapshots: ValuationSnapshot[] = [];
  const preserved: unknown[] = [];
  for (const candidate of envelope.snapshots) {
    const parsed = parseValuationSnapshot(candidate);
    if (parsed === null) {
      preserved.push(candidate);
    } else {
      snapshots.push(parsed);
    }
  }
  return { snapshots, preserved };
}

function oldestFirst(
  snapshots: readonly ValuationSnapshot[]
): ValuationSnapshot[] {
  return snapshots
    .map((snapshot, index) => ({ snapshot, index }))
    .sort(
      (left, right) =>
        Date.parse(left.snapshot.timestamp) -
          Date.parse(right.snapshot.timestamp) || left.index - right.index
    )
    .map(({ snapshot }) => snapshot);
}

function persistSnapshots(
  snapshots: readonly ValuationSnapshot[],
  preserved: readonly unknown[],
  storage: Storage
): void {
  let kept = oldestFirst(snapshots);
  for (;;) {
    try {
      storage.setItem(
        VALUATION_SNAPSHOT_STORAGE_KEY,
        JSON.stringify({
          version: VALUATION_SNAPSHOT_ENVELOPE_VERSION,
          snapshots: [
            ...kept.map(serializeValuationSnapshot),
            ...preserved,
          ],
        })
      );
      return;
    } catch (error) {
      if (!isQuotaError(error)) throw error;
      if (kept.length === 0) return;
      kept = kept.slice(1);
    }
  }
}

/**
 * Writes a valuation snapshot. Snapshots are write-once: if a snapshot already
 * exists for the same run and timestamp, the stored value is left untouched
 * and the existing snapshot is returned.
 */
export function writeValuationSnapshot(
  snapshot: ValuationSnapshot,
  storage: Storage = window.localStorage
): ValuationSnapshot {
  const { snapshots, preserved } = readSnapshotEnvelope(storage);
  const key = snapshotKey(snapshot.runId, snapshot.timestamp);
  const existing = snapshots.find(
    (candidate) => snapshotKey(candidate.runId, candidate.timestamp) === key
  );
  if (existing !== undefined) return existing;

  persistSnapshots([...snapshots, snapshot], preserved, storage);
  return snapshot;
}

/** Returns the snapshots for a run, ordered by timestamp ascending. */
export function loadValuationSnapshots(
  runId: string,
  storage: Storage = window.localStorage
): readonly ValuationSnapshot[] {
  const { snapshots } = readSnapshotEnvelope(storage);
  return oldestFirst(snapshots.filter((snapshot) => snapshot.runId === runId));
}

/**
 * Builds a valuation snapshot from a completed run. Per-unit values are
 * derived from the run result and the price table is the market's start price
 * for each asset.
 */
export function buildValuationSnapshot(
  run: ScenarioRun,
  record: Pick<RunRecord, "id" | "createdAt">
): ValuationSnapshot {
  const values: Record<string, string> = {
    cash: run.result.initialCash.toString(),
  };
  const prices: Record<string, string> = {};
  for (const asset of KNOWN_ASSET_SYMBOLS) {
    prices[asset] = run.market.startPrice;
  }
  const lastSnapshot = run.result.snapshots.at(-1);
  if (lastSnapshot !== undefined) {
    values.cash = lastSnapshot.cash.toString();
    for (const position of lastSnapshot.positions) {
      values[position.asset] = position.size.toString();
    }
  }
  return {
    version: VALUATION_SNAPSHOT_VERSION,
    runId: record.id,
    timestamp: record.createdAt,
    values,
    prices,
  };
}
