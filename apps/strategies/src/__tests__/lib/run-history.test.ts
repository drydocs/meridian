import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FixedPointDecimal, buildRegimeScenario } from "@meridian/strategies";
import type { BacktestSnapshot } from "@meridian/strategies";
import {
  MAX_RUN_HISTORY,
  MAX_RUN_HISTORY_IMPORT_BYTES,
  RUN_HISTORY_EXPORT_FORMAT,
  RUN_HISTORY_EXPORT_VERSION,
  RUN_HISTORY_STORAGE_KEY,
  RunHistoryImportError,
  createRunRecord,
  deleteRunHistoryRecord,
  exportRunRecords,
  importRunRecords,
  loadRunHistory,
  parseRunRecord,
  runHistoryExportFilename,
  saveRunHistory,
  serializeRunRecord,
  singleRunExportFilename,
} from "../../lib/run-history";
import { summarizeRiskMetrics } from "../../lib/risk-series";
import type { ScenarioRun } from "../../lib/scenario-run";

/** A run whose snapshots hold the given values, one day apart. */
function makeSeriesRun(...values: string[]): ScenarioRun {
  const run = makeRun("100");
  const snapshots = values.map((value, index): BacktestSnapshot => {
    const decimal = FixedPointDecimal.fromString(value);
    return {
      index,
      timestamp: Date.UTC(2025, 0, 1 + index),
      cash: decimal,
      positions: [],
      value: decimal,
    };
  });
  return { ...run, result: { ...run.result, snapshots } };
}

type StoredRecord = Record<string, unknown>;

/** Edits the single stored record in place, as an older build left it. */
function rewriteStoredRecord(edit: (record: StoredRecord) => StoredRecord) {
  const stored = JSON.parse(
    localStorage.getItem(RUN_HISTORY_STORAGE_KEY) ?? "{}"
  ) as { version: number; records: StoredRecord[] };
  stored.records = stored.records.map(edit);
  localStorage.setItem(RUN_HISTORY_STORAGE_KEY, JSON.stringify(stored));
}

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
    expect(loaded.records[0]?.scenario.strategy?.id).toBe(
      record.scenario.strategy?.id
    );
    expect(loaded.records[0]?.result.finalValue.toString()).toBe("110");
    expect(loaded.records[0]?.result.snapshots[1]?.value.toString()).toBe(
      "110"
    );
    expect(loaded.records[0]?.riskMetrics).toEqual(record.riskMetrics);
  });

  it("preserves composed attribution across save and reload", () => {
    const baseRun = makeRun("110");
    const runWithAttribution: ScenarioRun = {
      ...baseRun,
      attribution: {
        totalPnl: FixedPointDecimal.fromString("10"),
        totalFees: FixedPointDecimal.fromString("0.5"),
        members: [
          {
            id: "alpha",
            initialCapital: FixedPointDecimal.fromString("60"),
            snapshots: [
              {
                index: 0,
                timestamp: 1704067200000,
                value: FixedPointDecimal.fromString("60"),
                pnl: FixedPointDecimal.fromString("0"),
              },
              {
                index: 1,
                timestamp: 1704070800000,
                value: FixedPointDecimal.fromString("66"),
                pnl: FixedPointDecimal.fromString("6"),
              },
            ],
            finalValue: FixedPointDecimal.fromString("66"),
            pnlContribution: FixedPointDecimal.fromString("6"),
            totalFees: FixedPointDecimal.fromString("0.3"),
          },
          {
            id: "beta",
            initialCapital: FixedPointDecimal.fromString("40"),
            snapshots: [
              {
                index: 0,
                timestamp: 1704067200000,
                value: FixedPointDecimal.fromString("40"),
                pnl: FixedPointDecimal.fromString("0"),
              },
              {
                index: 1,
                timestamp: 1704070800000,
                value: FixedPointDecimal.fromString("44"),
                pnl: FixedPointDecimal.fromString("4"),
              },
            ],
            finalValue: FixedPointDecimal.fromString("44"),
            pnlContribution: FixedPointDecimal.fromString("4"),
            totalFees: FixedPointDecimal.fromString("0.2"),
          },
        ],
      },
    };
    const record = createRunRecord(
      runWithAttribution,
      new Date("2025-01-03T00:00:00.000Z")
    );
    saveRunHistory([record]);

    const loaded = loadRunHistory();
    expect(loaded.dropped).toBe(false);
    expect(loaded.records).toHaveLength(1);
    const restored = loaded.records[0]?.attribution;
    expect(restored).toBeDefined();
    expect(restored?.totalPnl.toString()).toBe("10");
    expect(restored?.totalFees.toString()).toBe("0.5");
    expect(restored?.members).toHaveLength(2);
    expect(restored?.members[0]?.id).toBe("alpha");
    expect(restored?.members[0]?.pnlContribution.toString()).toBe("6");
    expect(restored?.members[1]?.finalValue.toString()).toBe("44");
  });

  it("evicts the oldest run when the store exceeds its cap", () => {
    const records = Array.from({ length: MAX_RUN_HISTORY + 1 }, (_, index) =>
      createRunRecord(
        makeRun(String(index + 1)),
        new Date(Date.UTC(2025, 0, 1) + index * 1000)
      )
    );
    const saved = saveRunHistory(records);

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
    const unreadable = JSON.stringify({ version: 2, records: [{ id: "x" }] });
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
    stored.records.push({ id: "from-newer-build", version: 3 });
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

    const saved = saveRunHistory(records);
    setItem.mockRestore();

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

    expect(saveRunHistory([createRunRecord(makeRun("110"))])).toEqual([]);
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
    const records = saveRunHistory([first, second]);

    const remaining = deleteRunHistoryRecord(records, first.id);

    expect(remaining.map((record) => record.id)).toEqual([second.id]);
    expect(loadRunHistory().records.map((record) => record.id)).toEqual([
      second.id,
    ]);
  });
});

describe("run history risk metrics", () => {
  // Returns +10%, -10%, +10%, +10%.
  const SERIES = ["100", "110", "99", "108.9", "119.79"] as const;

  it("stores the same summary the risk panel shows", () => {
    const run = makeSeriesRun(...SERIES);
    const { step } = run.scenario.window;

    expect(createRunRecord(run).riskMetrics).toEqual({
      step,
      summary: summarizeRiskMetrics({
        snapshots: run.result.snapshots,
        step,
      }),
    });
  });

  it.each([
    ["every metric", SERIES],
    ["metrics without enough data", ["100", "90"]],
    ["an identical return every step", ["100", "110", "121", "133.1"]],
    ["a run that reached zero", ["100", "0", "5"]],
    ["a run without snapshots", []],
  ])("restores %s exactly", (_name, values) => {
    const record = createRunRecord(makeSeriesRun(...values));
    saveRunHistory([record]);

    const loaded = loadRunHistory();

    expect(loaded.dropped).toBe(false);
    expect(loaded.records[0]?.riskMetrics).toEqual(record.riskMetrics);
  });

  it("migrates a version 1 record to the numbers of a fresh record", () => {
    const record = createRunRecord(makeSeriesRun(...SERIES));
    saveRunHistory([record]);
    // Version 1 measured from the starting cash and did not annualize.
    rewriteStoredRecord((stored) => ({
      ...stored,
      version: 1,
      riskMetrics: {
        maxDrawdown: "0.100000000000000000",
        sharpeRatio: "0.500000000000000000",
        valueAtRisk: "0.100000000000000000",
      },
    }));

    const loaded = loadRunHistory();

    expect(loaded.dropped).toBe(false);
    expect(loaded.records).toEqual([record]);
  });

  it("writes a migrated record back once, as version 2", () => {
    const record = createRunRecord(makeSeriesRun(...SERIES));
    saveRunHistory([record]);
    rewriteStoredRecord((stored) => ({ ...stored, version: 1 }));

    saveRunHistory(loadRunHistory().records);

    const { records } = JSON.parse(
      localStorage.getItem(RUN_HISTORY_STORAGE_KEY) ?? "{}"
    ) as { records: StoredRecord[] };
    expect(records.map(({ id, version }) => ({ id, version }))).toEqual([
      { id: record.id, version: 2 },
    ]);
  });

  it.each([
    ["is missing", () => undefined],
    ["has no summary", () => ({ step: "PT1H" })],
    ["names another step", (risk: StoredRecord) => ({ ...risk, step: "P7D" })],
    [
      "has an unknown kind",
      (risk: StoredRecord) => ({
        ...risk,
        summary: { ...(risk.summary as StoredRecord), kind: "other" },
      }),
    ],
    [
      "has an unknown invalid reason",
      (risk: StoredRecord) => ({
        ...risk,
        summary: { kind: "invalid", reason: "other" },
      }),
    ],
    [
      "has a malformed metric",
      (risk: StoredRecord) => ({
        ...risk,
        summary: {
          ...(risk.summary as StoredRecord),
          calmarRatio: { status: "ok", value: "NaN" },
        },
      }),
    ],
  ])("skips a version 2 record whose summary %s", (_name, edit) => {
    saveRunHistory([createRunRecord(makeSeriesRun(...SERIES))]);
    rewriteStoredRecord((stored) => ({
      ...stored,
      riskMetrics: edit(stored.riskMetrics as StoredRecord),
    }));

    expect(loadRunHistory()).toEqual({ records: [], dropped: true });
  });
});

describe("run history export and import", () => {
  it("exposes serializeRunRecord and parseRunRecord wrappers", () => {
    const record = createRunRecord(
      makeRun("115"),
      new Date("2025-02-01T12:00:00.000Z")
    );
    const serialized = serializeRunRecord(record);
    const parsed = parseRunRecord(serialized);

    expect(parsed).not.toBeNull();
    expect(parsed?.id).toBe(record.id);
    expect(parsed?.result.finalValue.toString()).toBe("115");
    expect(parseRunRecord({ version: 1, id: "" })).toBeNull();
  });

  it("formats export filenames for all runs and a single run", () => {
    expect(runHistoryExportFilename(new Date("2025-03-09T23:59:59.000Z"))).toBe(
      "meridian-runs-2025-03-09.json"
    );
    expect(singleRunExportFilename("run-123")).toBe(
      "meridian-run-run-123.json"
    );
  });

  it("exports all runs and imports them into an empty history identically", () => {
    const first = createRunRecord(
      makeRun("110"),
      new Date("2025-01-03T00:00:00.000Z")
    );
    const second = createRunRecord(
      makeRun("125"),
      new Date("2025-01-04T00:00:00.000Z")
    );

    const exported = exportRunRecords([second, first]);
    expect(exported).toContain('\n  "format": "meridian-run-history"');
    const parsedEnvelope = JSON.parse(exported) as {
      format: string;
      version: number;
      records: unknown[];
    };
    expect(parsedEnvelope.format).toBe(RUN_HISTORY_EXPORT_FORMAT);
    expect(parsedEnvelope.version).toBe(RUN_HISTORY_EXPORT_VERSION);
    expect(parsedEnvelope.records).toHaveLength(2);

    const imported = importRunRecords(exported, []);
    expect(imported.imported).toBe(2);
    expect(imported.skippedInvalid).toBe(0);
    expect(imported.skippedDuplicate).toBe(0);
    expect(imported.records.map(serializeRunRecord)).toEqual(
      [second, first].map(serializeRunRecord)
    );
    expect(loadRunHistory().records.map(serializeRunRecord)).toEqual(
      [second, first].map(serializeRunRecord)
    );
  });

  it("reports every record as a duplicate on a second import and leaves history unchanged", () => {
    const first = createRunRecord(
      makeRun("110"),
      new Date("2025-01-03T00:00:00.000Z")
    );
    const second = createRunRecord(
      makeRun("120"),
      new Date("2025-01-04T00:00:00.000Z")
    );
    const exported = exportRunRecords([second, first]);

    const firstImport = importRunRecords(exported, []);
    const storedAfterFirst = localStorage.getItem(RUN_HISTORY_STORAGE_KEY);

    const secondImport = importRunRecords(exported, firstImport.records);
    expect(secondImport.imported).toBe(0);
    expect(secondImport.skippedInvalid).toBe(0);
    expect(secondImport.skippedDuplicate).toBe(2);
    expect(secondImport.records).toBe(firstImport.records);
    expect(localStorage.getItem(RUN_HISTORY_STORAGE_KEY)).toBe(
      storedAfterFirst
    );
  });

  it("imports valid records while skipping corrupted entries", () => {
    const valid = createRunRecord(
      makeRun("110"),
      new Date("2025-01-03T00:00:00.000Z")
    );
    const payload = JSON.stringify(
      {
        format: RUN_HISTORY_EXPORT_FORMAT,
        version: RUN_HISTORY_EXPORT_VERSION,
        records: [
          serializeRunRecord(valid),
          { ...serializeRunRecord(valid), id: "corrupt", result: "bad" },
        ],
      },
      null,
      2
    );

    const result = importRunRecords(payload, []);
    expect(result.imported).toBe(1);
    expect(result.skippedInvalid).toBe(1);
    expect(result.skippedDuplicate).toBe(0);
    expect(result.records.map((record) => record.id)).toEqual([valid.id]);
  });

  it("throws RunHistoryImportError for invalid files without modifying storage", () => {
    const existing = saveRunHistory([
      createRunRecord(makeRun("110"), new Date("2025-01-03T00:00:00.000Z")),
    ]);
    const before = localStorage.getItem(RUN_HISTORY_STORAGE_KEY);

    const expectImportFailure = (
      input: string,
      code: RunHistoryImportError["code"]
    ) => {
      try {
        importRunRecords(input, existing);
        expect.unreachable("expected importRunRecords to throw");
      } catch (error) {
        expect(error).toBeInstanceOf(RunHistoryImportError);
        expect((error as RunHistoryImportError).code).toBe(code);
      }
      expect(localStorage.getItem(RUN_HISTORY_STORAGE_KEY)).toBe(before);
    };

    expectImportFailure("{not json", "invalid-json");
    expectImportFailure(
      JSON.stringify({ format: "wrong-format", version: 1, records: [] }),
      "invalid-format"
    );
    expectImportFailure(
      JSON.stringify({
        format: RUN_HISTORY_EXPORT_FORMAT,
        version: 2,
        records: [],
      }),
      "unsupported-version"
    );
    expectImportFailure(
      JSON.stringify({
        format: RUN_HISTORY_EXPORT_FORMAT,
        version: 1,
        records: "not-an-array",
      }),
      "invalid-format"
    );
    expectImportFailure(
      "x".repeat(MAX_RUN_HISTORY_IMPORT_BYTES + 1),
      "too-large"
    );
  });

  it("keeps only the 50 newest records when importing 60 runs into an empty history", () => {
    const sixty = Array.from({ length: 60 }, (_, index) =>
      createRunRecord(
        makeRun(String(100 + index)),
        new Date(Date.UTC(2025, 0, 1) + index * 60_000)
      )
    );
    const exported = exportRunRecords(sixty);

    const result = importRunRecords(exported, []);
    expect(result.imported).toBe(60);
    expect(result.records).toHaveLength(MAX_RUN_HISTORY);
    expect(result.records[0]?.id).toBe(sixty[59]?.id);
    expect(result.records[MAX_RUN_HISTORY - 1]?.id).toBe(sixty[10]?.id);
    expect(result.records.some((record) => record.id === sixty[9]?.id)).toBe(
      false
    );
  });
});
