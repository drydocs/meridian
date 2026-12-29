import {
  FixedPointDecimal,
  KNOWN_ASSET_SYMBOLS,
  MARKET_REGIMES,
  parseScenario,
  ScenarioValidationError,
  serializeComposedAttribution,
  serializeSnapshots,
} from "@meridian/strategies";
import type {
  AssetSymbol,
  BacktestResult,
  BacktestSnapshot,
  ComposedAttribution,
  ComposedAttributionSnapshot,
  ComposedMemberAttribution,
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
import type { ScenarioRun } from "./scenario-run";

/** Keep the 50 most recent completed simulation runs in browser storage. */
export const MAX_RUN_HISTORY = 50;
export const RUN_HISTORY_STORAGE_KEY = "meridian.strategies.run-history.v1";
export const RUN_HISTORY_EXPORT_FORMAT = "meridian-run-history";
export const RUN_HISTORY_EXPORT_VERSION = 1;
export const MAX_RUN_HISTORY_IMPORT_BYTES = 5 * 1024 * 1024;
/** Version of the stored envelope; each record carries its own version. */
const RUN_HISTORY_VERSION = 1;
/**
 * Version 1 records stored three risk metrics measured differently from the
 * risk panel. They are still read, with the metrics recomputed on load.
 */
const LEGACY_RECORD_VERSION = 1;
const RUN_RECORD_VERSION = 2;
const FIXED_POINT_PATTERN = /^-?\d+(?:\.\d{1,7})?$/;
const KNOWN_ASSETS = new Set<string>(KNOWN_ASSET_SYMBOLS);

export interface RunRecord {
  readonly version: typeof RUN_RECORD_VERSION;
  readonly id: string;
  readonly createdAt: string;
  readonly scenario: Scenario;
  readonly market: ScenarioRun["market"];
  readonly result: BacktestResult;
  readonly attribution?: ComposedAttribution;
  readonly riskMetrics: RunRiskMetrics;
}

export interface SerializedRunRecord {
  readonly version: number;
  readonly id: string;
  readonly createdAt: string;
  readonly scenario: unknown;
  readonly market: unknown;
  readonly result: unknown;
  readonly attribution?: unknown;
  readonly riskMetrics: unknown;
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

function isMarket(value: unknown): value is ScenarioRun["market"] {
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

function hydrateAttribution(serialized: unknown): ComposedAttribution {
  if (typeof serialized !== "string") {
    throw new TypeError("run attribution must be serialized JSON");
  }
  const parsed: unknown = JSON.parse(serialized);
  if (
    !isObject(parsed) ||
    !isFixedPoint(parsed.totalPnl) ||
    !isFixedPoint(parsed.totalFees) ||
    !Array.isArray(parsed.members)
  ) {
    throw new TypeError("invalid run attribution");
  }

  const members = parsed.members.map((member): ComposedMemberAttribution => {
    if (
      !isObject(member) ||
      typeof member.id !== "string" ||
      !isFixedPoint(member.initialCapital) ||
      !isFixedPoint(member.finalValue) ||
      !isFixedPoint(member.pnlContribution) ||
      !isFixedPoint(member.totalFees) ||
      !Array.isArray(member.snapshots)
    ) {
      throw new TypeError("invalid attribution member");
    }

    const snapshots = member.snapshots.map(
      (snapshot): ComposedAttributionSnapshot => {
        if (
          !isObject(snapshot) ||
          typeof snapshot.index !== "number" ||
          !Number.isInteger(snapshot.index) ||
          typeof snapshot.timestamp !== "number" ||
          !Number.isFinite(snapshot.timestamp) ||
          !isFixedPoint(snapshot.value) ||
          !isFixedPoint(snapshot.pnl)
        ) {
          throw new TypeError("invalid attribution snapshot");
        }
        return {
          index: snapshot.index,
          timestamp: snapshot.timestamp,
          value: FixedPointDecimal.fromString(snapshot.value),
          pnl: FixedPointDecimal.fromString(snapshot.pnl),
        };
      }
    );

    return {
      id: member.id,
      initialCapital: FixedPointDecimal.fromString(member.initialCapital),
      snapshots,
      finalValue: FixedPointDecimal.fromString(member.finalValue),
      pnlContribution: FixedPointDecimal.fromString(member.pnlContribution),
      totalFees: FixedPointDecimal.fromString(member.totalFees),
    };
  });

  return {
    members,
    totalPnl: FixedPointDecimal.fromString(parsed.totalPnl),
    totalFees: FixedPointDecimal.fromString(parsed.totalFees),
  };
}

function isReadableVersion(version: unknown): boolean {
  return version === RUN_RECORD_VERSION || version === LEGACY_RECORD_VERSION;
}

export function deserializeRecord(value: unknown): RunRecord | null {
  if (!isObject(value) || !isReadableVersion(value.version)) return null;
  if (
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    typeof value.createdAt !== "string" ||
    !Number.isFinite(Date.parse(value.createdAt)) ||
    !isObject(value.result) ||
    !isMarket(value.market)
  ) {
    return null;
  }

  let scenario: Scenario;
  let snapshots: readonly BacktestSnapshot[];
  let attribution: ComposedAttribution | undefined;
  try {
    scenario = parseScenario(value.scenario);
    snapshots = hydrateSnapshots(value.result.snapshots);
    if (value.attribution !== undefined) {
      attribution = hydrateAttribution(value.attribution);
    }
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
    market: value.market,
    result: hydrated,
    ...(attribution ? { attribution } : {}),
    riskMetrics,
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
    ...(record.attribution
      ? { attribution: serializeComposedAttribution(record.attribution) }
      : {}),
    riskMetrics: serializeRunRiskMetrics(record.riskMetrics),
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
 * Stores the newest records. When the browser rejects the write for lack of
 * space, the oldest record is evicted and the write retried, so a finished run
 * never throws. The records that were actually stored are returned.
 */
function persist(
  records: readonly RunRecord[],
  storage: Storage
): readonly RunRecord[] {
  const preserved = unsupportedStoredRecords(storage);
  let kept = newestFirst(records).slice(0, MAX_RUN_HISTORY);
  for (;;) {
    try {
      storage.setItem(
        RUN_HISTORY_STORAGE_KEY,
        JSON.stringify({
          version: RUN_HISTORY_VERSION,
          records: [...kept.map(serializeRecord), ...preserved],
        })
      );
      return kept;
    } catch (error) {
      if (!isQuotaError(error)) throw error;
      if (kept.length === 0) return kept;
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

export function createRunRecord(
  run: ScenarioRun,
  createdAt = new Date()
): RunRecord {
  const timestamp = createdAt.toISOString();
  return {
    version: RUN_RECORD_VERSION,
    id: makeId(timestamp),
    createdAt: timestamp,
    scenario: run.scenario,
    market: run.market,
    result: run.result,
    ...(run.attribution ? { attribution: run.attribution } : {}),
    riskMetrics: runRiskMetrics(run),
  };
}

export function saveRunHistory(
  records: readonly RunRecord[],
  storage: Storage = window.localStorage
): readonly RunRecord[] {
  return persist(records, storage);
}

export function deleteRunHistoryRecord(
  records: readonly RunRecord[],
  id: string,
  storage: Storage = window.localStorage
): readonly RunRecord[] {
  return persist(
    records.filter((record) => record.id !== id),
    storage
  );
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

  const records = saveRunHistory([...importedRecords, ...existing], storage);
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
    ...(record.attribution ? { attribution: record.attribution } : {}),
  };
}
