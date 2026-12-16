import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FixedPointDecimal, buildRegimeScenario } from "@meridian/strategies";
import type { BacktestSnapshot } from "@meridian/strategies";
import {
  MAX_RUN_HISTORY,
  MAX_STORED_SNAPSHOTS,
  RUN_HISTORY_STORAGE_KEY,
  RUN_HISTORY_VERSION,
  createRunRecord,
  deleteRunHistoryRecord,
  estimateRunHistoryBytes,
  loadRunHistory,
  saveRunHistory,
} from "../../lib/run-history";
import type { ScenarioRun } from "../../lib/scenario-run";

function makeRun(value: string): ScenarioRun {
  const decimal = FixedPointDecimal.fromString(value);
  const initialCash = FixedPointDecimal.fromString("100");
  const snapshots: BacktestSnapshot[] = [
    {
      index: 0,
      timestamp: Date.UTC(2025, 0, 1),
      cash: initialCash,
      positions: [],
      value: initialCash,
    },
    {
      index: 1,
      timestamp: Date.UTC(2025, 0, 2),
      cash: decimal,
      positions: [],
      value: decimal,
    },
  ];
  return {
    scenario: buildRegimeScenario("trending"),
    market: {
      regime: "trending",
      startPrice: "1",
      drift: "0",
      volatility: "0",
      cashRateAnnual: "0.05",
    },
    result: {
      strategyName: "buy-and-hold",
      initialCash,
      snapshots,
      finalValue: decimal,
      strategyEquity: decimal,
      totalInterest: FixedPointDecimal.fromString("0"),
      totalFunding: FixedPointDecimal.fromString("0"),
      totalFees: FixedPointDecimal.fromString("0"),
    },
  };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

describe("run history storage", () => {
  it("saves and restores scenarios, result decimals, snapshots, and risk metrics", () => {
    const record = createRunRecord(
      makeRun("110"),
      new Date("2025-01-03T00:00:00.000Z")
    );
    saveRunHistory([record]);

    const loaded = loadRunHistory();

    expect(loaded.dropped).toBe(false);
    expect(loaded.records).toHaveLength(1);
    expect(loaded.records[0]?.scenario.strategy.id).toBe(
      record.scenario.strategy.id
    );
    expect(loaded.records[0]?.result.finalValue.toString()).toBe("110");
    expect(loaded.records[0]?.result.snapshots[1]?.value.toString()).toBe(
      "110"
    );
    expect(loaded.records[0]?.riskMetrics.maxDrawdown).toMatch(/^0(?:\.0+)?$/);
  });

  it("evicts the oldest run when the store exceeds its cap", () => {
    const records = Array.from({ length: MAX_RUN_HISTORY + 1 }, (_, index) =>
      createRunRecord(
        makeRun(String(index + 1)),
        new Date(Date.UTC(2025, 0, 1) + index * 1000)
      )
    );
    const { records: saved, evicted } = saveRunHistory(records);

    expect(evicted).toBe(0);
    expect(saved).toHaveLength(MAX_RUN_HISTORY);
    expect(saved.some((record) => record.id === records[0]?.id)).toBe(false);
    expect(loadRunHistory().records[0]?.id).toBe(
      records[records.length - 1]?.id
    );
  });

  it("skips corrupted and unknown-version records without losing valid runs", () => {
    const valid = createRunRecord(makeRun("110"));
    saveRunHistory([valid]);
    const stored = JSON.parse(
      localStorage.getItem(RUN_HISTORY_STORAGE_KEY) ?? "{}"
    ) as { version: number; records: unknown[] };
    const storedRecord = stored.records[0] as Record<string, unknown>;
    stored.records.push(
      { ...storedRecord, version: 99 },
      { ...storedRecord, result: { snapshots: "not json" } }
    );
    localStorage.setItem(RUN_HISTORY_STORAGE_KEY, JSON.stringify(stored));

    const loaded = loadRunHistory();

    expect(loaded.dropped).toBe(true);
    expect(loaded.records.map((record) => record.id)).toEqual([valid.id]);
    // Unreadable records stay in storage; a load never rewrites them.
    expect(
      JSON.parse(localStorage.getItem(RUN_HISTORY_STORAGE_KEY) ?? "{}").records
    ).toHaveLength(3);
  });

  it("leaves unreadable stored data in place", () => {
    const unreadable = JSON.stringify({ version: 99, records: [{ id: "x" }] });
    localStorage.setItem(RUN_HISTORY_STORAGE_KEY, unreadable);
    expect(loadRunHistory()).toEqual({ records: [], dropped: true });
    expect(localStorage.getItem(RUN_HISTORY_STORAGE_KEY)).toBe(unreadable);

    localStorage.setItem(RUN_HISTORY_STORAGE_KEY, "{not json");
    expect(loadRunHistory()).toEqual({ records: [], dropped: true });
    expect(localStorage.getItem(RUN_HISTORY_STORAGE_KEY)).toBe("{not json");
  });

  it("keeps records from a newer build when it saves", () => {
    const valid = createRunRecord(makeRun("110"));
    saveRunHistory([valid]);
    const stored = JSON.parse(
      localStorage.getItem(RUN_HISTORY_STORAGE_KEY) ?? "{}"
    ) as { version: number; records: unknown[] };
    stored.records.push({ id: "from-newer-build", version: 99 });
    localStorage.setItem(RUN_HISTORY_STORAGE_KEY, JSON.stringify(stored));

    saveRunHistory([valid, createRunRecord(makeRun("120"))]);

    const after = JSON.parse(
      localStorage.getItem(RUN_HISTORY_STORAGE_KEY) ?? "{}"
    ) as { records: { id: string }[] };
    expect(
      after.records.some((record) => record.id === "from-newer-build")
    ).toBe(true);
  });

  it("evicts the oldest runs and keeps the newest when storage is full", () => {
    const records = Array.from({ length: 4 }, (_, index) =>
      createRunRecord(
        makeRun(String(index + 1)),
        new Date(Date.UTC(2025, 0, 1) + index * 1000)
      )
    );
    const real = Storage.prototype.setItem;
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if ((JSON.parse(value) as { records: unknown[] }).records.length > 2) {
          throw new DOMException("full", "QuotaExceededError");
        }
        real.call(this, key, value);
      });

    const { records: saved, evicted } = saveRunHistory(records);
    setItem.mockRestore();

    expect(evicted).toBe(2);
    expect(saved.map((record) => record.id)).toEqual([
      records[3]?.id,
      records[2]?.id,
    ]);
    expect(loadRunHistory().records.map((record) => record.id)).toEqual([
      records[3]?.id,
      records[2]?.id,
    ]);
  });

  it("does not throw when even one run does not fit", () => {
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
      });

    expect(saveRunHistory([createRunRecord(makeRun("110"))])).toEqual({
      records: [],
      evicted: 1,
    });
    setItem.mockRestore();
  });

  it("rethrows errors that are not quota errors", () => {
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("denied");
      });

    expect(() => saveRunHistory([createRunRecord(makeRun("110"))])).toThrow(
      "denied"
    );
    setItem.mockRestore();
  });

  it("deletes a run and persists the remaining history", () => {
    const first = createRunRecord(makeRun("110"));
    const second = createRunRecord(makeRun("120"));
    const { records } = saveRunHistory([first, second]);

    const remaining = deleteRunHistoryRecord(records, first.id);

    expect(remaining.map((record) => record.id)).toEqual([second.id]);
    expect(loadRunHistory().records.map((record) => record.id)).toEqual([
      second.id,
    ]);
  });

  it("merges saves across two storage handles so a run saved in tab B survives a later save in tab A", () => {
    const backing = new Map<string, string>();
    const makeHandle = (): Storage => ({
      get length() {
        return backing.size;
      },
      clear: () => backing.clear(),
      getItem: (key) => backing.get(key) ?? null,
      key: (index) => Array.from(backing.keys())[index] ?? null,
      removeItem: (key) => {
        backing.delete(key);
      },
      setItem: (key, value) => {
        backing.set(key, value);
      },
    });

    const tabAStorage = makeHandle();
    const tabBStorage = makeHandle();

    const initial = createRunRecord(
      makeRun("105"),
      new Date("2025-01-01T00:00:00.000Z")
    );
    saveRunHistory([initial], tabAStorage);

    // Tab A loaded before tab B saved.
    const tabAState = loadRunHistory(tabAStorage).records;

    // Tab B saves a new run and fires a StorageEvent.
    const fromTabB = createRunRecord(
      makeRun("115"),
      new Date("2025-01-02T00:00:00.000Z")
    );
    saveRunHistory([fromTabB, ...loadRunHistory(tabBStorage).records], tabBStorage);
    const event = new StorageEvent("storage", {
      key: RUN_HISTORY_STORAGE_KEY,
      newValue: tabBStorage.getItem(RUN_HISTORY_STORAGE_KEY),
    });
    window.dispatchEvent(event);

    // Tab A saves using its stale in-memory state; tab B's run must survive.
    const fromTabA = createRunRecord(
      makeRun("125"),
      new Date("2025-01-03T00:00:00.000Z")
    );
    const { records: merged } = saveRunHistory(
      [fromTabA, ...tabAState],
      tabAStorage
    );

    expect(merged.map((record) => record.id)).toEqual([
      fromTabA.id,
      fromTabB.id,
      initial.id,
    ]);
  });

  it("migrates v1 records on load with snapshotsDownsampled set to false", () => {
    const record = createRunRecord(makeRun("110"));
    saveRunHistory([record]);
    const stored = JSON.parse(
      localStorage.getItem(RUN_HISTORY_STORAGE_KEY) ?? "{}"
    ) as { version: number; records: Record<string, unknown>[] };
    const v1Record: Record<string, unknown> = {
      ...stored.records[0],
      version: 1,
    };
    delete v1Record.snapshotsDownsampled;
    localStorage.setItem(
      RUN_HISTORY_STORAGE_KEY,
      JSON.stringify({ version: 1, records: [v1Record] })
    );

    const loaded = loadRunHistory();
    expect(loaded.dropped).toBe(false);
    expect(loaded.records).toHaveLength(1);
    expect(loaded.records[0]?.version).toBe(RUN_HISTORY_VERSION);
    expect(loaded.records[0]?.snapshotsDownsampled).toBe(false);
  });

  it("downsamples runs over 500 steps while preserving final value and risk metrics", () => {
    const steps = 1200;
    const initialCash = FixedPointDecimal.fromString("100");
    const snapshots: BacktestSnapshot[] = Array.from({ length: steps }, (_, index) => {
      const value = FixedPointDecimal.fromString(
        (100 + index * 0.25 + (index % 7 === 0 ? -3 : 0)).toFixed(2)
      );
      return {
        index,
        timestamp: Date.UTC(2025, 0, 1) + index * 3600_000,
        cash: value,
        positions: [],
        value,
      };
    });
    const finalValue = snapshots[snapshots.length - 1]!.value;
    const largeRun: ScenarioRun = {
      scenario: buildRegimeScenario("trending"),
      market: {
        regime: "trending",
        startPrice: "1",
        drift: "0",
        volatility: "0",
        cashRateAnnual: "0.05",
      },
      result: {
        strategyName: "buy-and-hold",
        initialCash,
        snapshots,
        finalValue,
        strategyEquity: finalValue,
        totalInterest: FixedPointDecimal.fromString("0"),
        totalFunding: FixedPointDecimal.fromString("0"),
        totalFees: FixedPointDecimal.fromString("0"),
      },
    };

    const record = createRunRecord(largeRun);
    expect(record.snapshotsDownsampled).toBe(true);
    expect(record.result.snapshots).toHaveLength(MAX_STORED_SNAPSHOTS);
    expect(record.result.snapshots[0]?.index).toBe(0);
    expect(record.result.snapshots[MAX_STORED_SNAPSHOTS - 1]?.index).toBe(
      steps - 1
    );
    expect(record.result.finalValue.toString()).toBe(finalValue.toString());

    saveRunHistory([record]);
    const reloaded = loadRunHistory().records[0]!;
    expect(reloaded.snapshotsDownsampled).toBe(true);
    expect(reloaded.result.finalValue.toString()).toBe(finalValue.toString());
    expect(reloaded.riskMetrics).toEqual(record.riskMetrics);
    expect(estimateRunHistoryBytes([reloaded])).toBeGreaterThan(0);
  });
});
