import {
  Decimal,
  FixedPointDecimal,
  KNOWN_ASSET_SYMBOLS,
  MARKET_REGIMES,
  maxDrawdown,
  parseScenario,
  ScenarioValidationError,
  sharpeRatio,
  serializeSnapshots,
  valueAtRisk,
} from "@meridian/strategies";
import type {
  AssetSymbol,
  BacktestResult,
  BacktestSnapshot,
  Position,
  Scenario,
  VenuePosition,
} from "@meridian/strategies";
import type { ScenarioRun } from "./scenario-run";

/** Keep the 50 most recent completed simulation runs in browser storage. */
export const MAX_RUN_HISTORY = 50;
/** Downsample stored snapshots to at most 500 points for large runs. */
export const MAX_STORED_SNAPSHOTS = 500;
export const RUN_HISTORY_STORAGE_KEY = "meridian.strategies.run-history.v1";
export const RUN_HISTORY_VERSION = 2;
const SUPPORTED_VERSIONS = new Set<number>([1, RUN_HISTORY_VERSION]);
const DECIMAL_PATTERN = /^-?\d+(?:\.\d{1,18})?$/;
const FIXED_POINT_PATTERN = /^-?\d+(?:\.\d{1,7})?$/;
const KNOWN_ASSETS = new Set<string>(KNOWN_ASSET_SYMBOLS);

export interface RunRiskMetrics {
  readonly maxDrawdown: string;
  readonly sharpeRatio: string;
  readonly valueAtRisk: string;
}

export interface RunRecord {
  readonly version: typeof RUN_HISTORY_VERSION;
  readonly id: string;
  readonly createdAt: string;
  readonly scenario: Scenario;
  readonly market: ScenarioRun["market"];
  readonly result: BacktestResult;
  readonly riskMetrics: RunRiskMetrics;
  readonly snapshotsDownsampled: boolean;
}

interface SerializedRunRecord {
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

export interface LoadedRunHistory {
  readonly records: readonly RunRecord[];
  readonly dropped: boolean;
}

let fallbackId = 0;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDecimal(value: unknown): value is string {
  return typeof value === "string" && DECIMAL_PATTERN.test(value);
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

function deserializeRecord(value: unknown): RunRecord | null {
  if (
    !isObject(value) ||
    typeof value.version !== "number" ||
    !SUPPORTED_VERSIONS.has(value.version)
  ) {
    return null;
  }
  if (
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    typeof value.createdAt !== "string" ||
    !Number.isFinite(Date.parse(value.createdAt)) ||
    !isObject(value.result) ||
    !isObject(value.riskMetrics) ||
    !isMarket(value.market)
  ) {
    return null;
  }

  let snapshotsDownsampled = false;
  if (value.version === RUN_HISTORY_VERSION) {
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
  const riskMetrics = value.riskMetrics;
  if (
    typeof result.strategyName !== "string" ||
    !isFixedPoint(result.initialCash) ||
    !isFixedPoint(result.finalValue) ||
    !isFixedPoint(result.strategyEquity) ||
    !isFixedPoint(result.totalInterest) ||
    !isFixedPoint(result.totalFunding) ||
    !isFixedPoint(result.totalFees) ||
    !isDecimal(riskMetrics.maxDrawdown) ||
    !isDecimal(riskMetrics.sharpeRatio) ||
    !isDecimal(riskMetrics.valueAtRisk)
  ) {
    return null;
  }

  return {
    version: RUN_HISTORY_VERSION,
    id: value.id,
    createdAt: value.createdAt,
    scenario,
    market: value.market,
    result: {
      strategyName: result.strategyName,
      initialCash: FixedPointDecimal.fromString(result.initialCash),
      snapshots,
      finalValue: FixedPointDecimal.fromString(result.finalValue),
      strategyEquity: FixedPointDecimal.fromString(result.strategyEquity),
      totalInterest: FixedPointDecimal.fromString(result.totalInterest),
      totalFunding: FixedPointDecimal.fromString(result.totalFunding),
      totalFees: FixedPointDecimal.fromString(result.totalFees),
    },
    riskMetrics: {
      maxDrawdown: riskMetrics.maxDrawdown,
      sharpeRatio: riskMetrics.sharpeRatio,
      valueAtRisk: riskMetrics.valueAtRisk,
    },
    snapshotsDownsampled,
  };
}

function serializeRecord(record: RunRecord): SerializedRunRecord {
  return {
    version: RUN_HISTORY_VERSION,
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
    riskMetrics: record.riskMetrics,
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
      typeof envelope.version !== "number" ||
      !SUPPORTED_VERSIONS.has(envelope.version) ||
      !Array.isArray(envelope.records)
    ) {
      return [];
    }
    return envelope.records.filter(
      (record) =>
        isObject(record) &&
        typeof record.version === "number" &&
        !SUPPORTED_VERSIONS.has(record.version)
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
    typeof envelope.version !== "number" ||
    !SUPPORTED_VERSIONS.has(envelope.version) ||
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

function calculateRiskMetrics(result: BacktestResult): RunRiskMetrics {
  const scale = 18;
  const one = Decimal.one(scale);
  let peak = Decimal.fromString(result.initialCash.toString(), scale);
  const drawdowns: Decimal[] = [];
  const returns: Decimal[] = [];
  let previous = peak;

  for (const snapshot of result.snapshots) {
    const value = Decimal.fromString(snapshot.value.toString(), scale);
    if (value.gt(peak)) peak = value;
    if (peak.isPositive()) {
      drawdowns.push(value.div(peak).sub(one));
    }
    if (previous.isPositive()) {
      returns.push(value.sub(previous).div(previous));
    }
    previous = value;
  }

  let sharpe = Decimal.zero(scale);
  if (returns.length >= 2) {
    try {
      sharpe = sharpeRatio(returns);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }
  return {
    maxDrawdown: maxDrawdown(drawdowns).toString(),
    sharpeRatio: sharpe.toString(),
    valueAtRisk:
      returns.length > 0 ? valueAtRisk(returns, 0.95).toString() : "0",
  };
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
  const riskMetrics = calculateRiskMetrics(run.result);
  const snapshotsDownsampled =
    run.result.snapshots.length > MAX_STORED_SNAPSHOTS;
  const snapshots = snapshotsDownsampled
    ? downsampleSnapshots(run.result.snapshots)
    : run.result.snapshots;
  return {
    version: RUN_HISTORY_VERSION,
    id: makeId(timestamp),
    createdAt: timestamp,
    scenario: run.scenario,
    market: run.market,
    result: snapshotsDownsampled ? { ...run.result, snapshots } : run.result,
    riskMetrics,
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

export function toScenarioRun(record: RunRecord): ScenarioRun {
  return {
    scenario: record.scenario,
    market: record.market,
    result: record.result,
  };
}
