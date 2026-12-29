import { describe, it, expect } from "vitest";
import {
  SCENARIO_SCHEMA_VERSION,
  ScenarioValidationError,
  durationToMilliseconds,
  toIsoInstant,
} from "./scenario";
import type { Scenario } from "./scenario";
import { FixedPointDecimal } from "./types";
import type { AssetSymbol, SimulationTimestamp } from "./types";
import { XorShift64, derivePathSeed } from "./rng";
import {
  REPORT_FORMAT_VERSION,
  serializeReport,
  deserializeReport,
  reportToJSON,
  reportFromJSON,
  buildWarmStartContext,
  mergeReports,
  restoreGenerators,
  UnknownReportVersionError,
  isUnknownReportVersionError,
} from "./report";
import type {
  GeneratorStates,
  RunReport,
  ReportRiskMetrics,
  EventCounts,
  ReportPortfolioState,
  SerializedRunReport,
} from "./report";

// ─── Fixtures ────────────────────────────────────────────────────────────────

const T0: SimulationTimestamp = 1_700_000_000_000;
const T1: SimulationTimestamp = T0 + 86_400_000; // +1 day
const T2: SimulationTimestamp = T1 + 86_400_000; // +2 days

const USDC: AssetSymbol = "USDC";
const EURC: AssetSymbol = "EURC";

const STEP = "P1D";
const ENGINE_VERSION = "0.1.0";

function makeScenario(
  start: SimulationTimestamp,
  end: SimulationTimestamp
): Scenario {
  return {
    schemaVersion: SCENARIO_SCHEMA_VERSION,
    window: { start: toIsoInstant(start), end: toIsoInstant(end), step: STEP },
    assets: [USDC, EURC],
    source: { price: "horizon", rate: "blend" },
    costs: { swapFeeRate: "0.003", networkFee: "0.0000100" },
    startingCapital: "150",
    strategy: {
      id: "delta-neutral",
      version: "1",
      params: { targetLeverage: "2", neutralityBandBps: "50" },
    },
    seed: "report-tests",
  };
}

function makeRiskMetrics(
  maxDrawdown: string,
  sharpeProxy: string,
  volatility: string
): ReportRiskMetrics {
  return {
    maxDrawdown: FixedPointDecimal.fromString(maxDrawdown),
    sharpeProxy: FixedPointDecimal.fromString(sharpeProxy),
    volatility: FixedPointDecimal.fromString(volatility),
    valueAtRisk: FixedPointDecimal.fromString("0.0300000"),
    conditionalValueAtRisk: FixedPointDecimal.fromString("0.0450000"),
    downsideDeviation: FixedPointDecimal.fromString("0.0060000"),
    sortinoRatio: FixedPointDecimal.fromString("2.0000000"),
    calmarRatio: null,
  };
}

function makeEventCounts(partial?: Partial<EventCounts>): EventCounts {
  return {
    rebalances: 3,
    deposits: 1,
    withdrawals: 0,
    priceFeedMisses: 2,
    ...partial,
  };
}

function makePortfolioState(
  timestamp: SimulationTimestamp,
  usdcAmt: string,
  eurcAmt: string,
  totalValue: string
): ReportPortfolioState {
  return {
    timestamp,
    holdings: {
      USDC: FixedPointDecimal.fromString(usdcAmt),
      EURC: FixedPointDecimal.fromString(eurcAmt),
    },
    totalValue: FixedPointDecimal.fromString(totalValue),
  };
}

// One stream per asset. The USDC state is past 2^53, so a wire format that went
// through a JSON number would lose it.
const STREAM_USDC = "price:USDC";
const STREAM_EURC = "price:EURC";
const GENERATORS_START: GeneratorStates = {
  [STREAM_USDC]: 0x1234n,
  [STREAM_EURC]: 0x5678n,
};
const GENERATORS_END: GeneratorStates = {
  [STREAM_USDC]: 0xfedcba9876543211n,
  [STREAM_EURC]: 0x9abcn,
};

function makeReport(start = T0, end = T1, finalTs = T1): RunReport {
  return {
    version: REPORT_FORMAT_VERSION,
    scenario: makeScenario(start, end),
    engineVersion: ENGINE_VERSION,
    riskMetrics: makeRiskMetrics("0.0500000", "0.0120000", "0.0080000"),
    eventCounts: makeEventCounts(),
    finalState: makePortfolioState(
      finalTs,
      "100.5000000",
      "50.2500000",
      "154.3200000"
    ),
    generators: { start: GENERATORS_START, end: GENERATORS_END },
  };
}

// A continuation of `base`, built through the warm-start entry point so every
// merge invariant holds before a test overrides the field it is about.
function continueFrom(
  base: RunReport,
  end: SimulationTimestamp,
  overrides: Partial<Scenario> = {}
): RunReport {
  const ctx = buildWarmStartContext(base, { newEndTimestamp: end });
  return {
    ...makeReport(Date.parse(ctx.scenario.window.start), end, end),
    scenario: { ...ctx.scenario, ...overrides },
    generators: {
      start: ctx.generatorStates,
      end: { [STREAM_USDC]: 0xabcdefn, [STREAM_EURC]: 0x123n },
    },
  };
}

// ─── Round-trip fidelity ──────────────────────────────────────────────────────

describe("serializeReport / deserializeReport", () => {
  it("round-trips a report without value drift", () => {
    const original = makeReport();
    const restored = deserializeReport(serializeReport(original));

    expect(restored.version).toBe(original.version);

    // The scenario is everything needed to reproduce the run, so it is compared
    // whole rather than field by field.
    expect(restored.scenario).toEqual(original.scenario);
    expect(restored.engineVersion).toBe(original.engineVersion);

    // Risk metrics – compare at stroop level so no float drift can occur
    expect(restored.riskMetrics.maxDrawdown.toStroops()).toBe(
      original.riskMetrics.maxDrawdown.toStroops()
    );
    expect(restored.riskMetrics.sharpeProxy.toStroops()).toBe(
      original.riskMetrics.sharpeProxy.toStroops()
    );
    expect(restored.riskMetrics.volatility.toStroops()).toBe(
      original.riskMetrics.volatility.toStroops()
    );
    expect(restored.riskMetrics.valueAtRisk.toStroops()).toBe(
      original.riskMetrics.valueAtRisk.toStroops()
    );
    expect(restored.riskMetrics.conditionalValueAtRisk.toStroops()).toBe(
      original.riskMetrics.conditionalValueAtRisk.toStroops()
    );
    expect(restored.riskMetrics.downsideDeviation.toStroops()).toBe(
      original.riskMetrics.downsideDeviation.toStroops()
    );
    expect(restored.riskMetrics.sortinoRatio?.toStroops()).toBe(
      original.riskMetrics.sortinoRatio?.toStroops()
    );
    expect(restored.riskMetrics.calmarRatio).toBeNull();

    // Event counts
    expect(restored.eventCounts).toEqual(original.eventCounts);

    // Final state
    expect(restored.finalState.timestamp).toBe(original.finalState.timestamp);
    expect(restored.finalState.totalValue.toStroops()).toBe(
      original.finalState.totalValue.toStroops()
    );
    expect(restored.finalState.holdings[USDC]!.toStroops()).toBe(
      original.finalState.holdings[USDC]!.toStroops()
    );
    expect(restored.finalState.holdings[EURC]!.toStroops()).toBe(
      original.finalState.holdings[EURC]!.toStroops()
    );
  });

  it("carries the seed, source, capital and strategy config that determine the run", () => {
    const restored = deserializeReport(serializeReport(makeReport()));

    expect(restored.scenario.seed).toBe("report-tests");
    expect(restored.scenario.source).toEqual({
      price: "horizon",
      rate: "blend",
    });
    expect(restored.scenario.costs).toEqual({
      swapFeeRate: "0.003",
      networkFee: "0.0000100",
    });
    expect(restored.scenario.startingCapital).toBe("150");
    expect(restored.scenario.strategy?.params).toEqual({
      targetLeverage: "2",
      neutralityBandBps: "50",
    });
  });

  it("carries a composition with its constraints and drift through the wire format", () => {
    const base = makeReport();
    const composedScenario: Scenario = {
      schemaVersion: 3,
      window: base.scenario.window,
      assets: [USDC, EURC],
      source: { price: "horizon", rate: "blend" },
      costs: { swapFeeRate: "0.003", networkFee: "0.0000100" },
      startingCapital: "150",
      seed: "report-tests",
      composition: {
        members: [
          {
            id: "usdc-core",
            allocation: "0.6",
            strategy: {
              id: "buy-and-hold",
              version: "1.0.0",
              params: { asset: "USDC" },
            },
          },
          {
            id: "eurc-core",
            allocation: "0.4",
            strategy: {
              id: "buy-and-hold",
              version: "1.0.0",
              params: { asset: "EURC" },
            },
          },
        ],
        constraints: {
          mode: "clamp",
          maxMemberWeight: "0.8",
          maxMemberCount: 4,
        },
        drift: { threshold: "0.05", calendarIntervalMs: 86_400_000 },
      },
    };
    const restored = deserializeReport(
      serializeReport({ ...base, scenario: composedScenario })
    );

    expect(restored.scenario.strategy).toBeUndefined();
    expect(restored.scenario.composition).toEqual(composedScenario.composition);

    const bare = deserializeReport(
      serializeReport({
        ...base,
        scenario: {
          ...composedScenario,
          composition: { members: composedScenario.composition!.members },
        },
      })
    );
    expect(bare.scenario.composition?.members).toHaveLength(2);
    expect(bare.scenario.composition?.constraints).toBeUndefined();
    expect(bare.scenario.composition?.drift).toBeUndefined();
  });

  it("preserves full 7-decimal-place precision for tiny values", () => {
    const report: RunReport = {
      ...makeReport(),
      riskMetrics: makeRiskMetrics("0.0000001", "0.0000001", "0.0000001"),
      finalState: makePortfolioState(T1, "0.0000001", "0.0000001", "0.0000002"),
    };

    const restored = deserializeReport(serializeReport(report));

    expect(restored.riskMetrics.maxDrawdown.toStroops()).toBe(1n);
    expect(restored.finalState.holdings[USDC]!.toStroops()).toBe(1n);
    expect(restored.finalState.totalValue.toStroops()).toBe(2n);
  });

  it("preserves large stroop values without precision loss", () => {
    // 1,000,000 USDC — stroops: 10_000_000_000_000
    const report: RunReport = {
      ...makeReport(),
      finalState: makePortfolioState(T1, "1000000", "0", "1000000"),
    };

    const restored = deserializeReport(serializeReport(report));
    expect(restored.finalState.holdings[USDC]!.toStroops()).toBe(
      10_000_000_000_000n
    );
    expect(restored.finalState.totalValue.toStroops()).toBe(
      10_000_000_000_000n
    );
  });

  it("serialized holdings are stroop strings, not decimal strings", () => {
    const report = makeReport();
    const wire = serializeReport(report);
    // Each holding value must be a plain integer string (no dot)
    for (const val of Object.values(wire.finalState.holdings)) {
      expect(val).toMatch(/^-?\d+$/);
    }
    expect(wire.riskMetrics.maxDrawdown).toMatch(/^-?\d+$/);
  });

  it("assets array order is preserved", () => {
    const report = makeReport();
    const wire = serializeReport(report);
    expect(wire.scenario.assets).toEqual(["USDC", "EURC"]);
    const restored = deserializeReport(wire);
    expect(restored.scenario.assets).toEqual(["USDC", "EURC"]);
  });

  it("rejects a malformed stroop value instead of reading it as a number", () => {
    // `BigInt("")` is 0n and `BigInt("0x10")` is 16n, so an unvalidated
    // deserializer would turn a corrupted report into a real position.
    for (const malformed of ["", " ", "0x10", "+5", "1.5", "12abc"]) {
      const wire = serializeReport(makeReport());
      const corrupted = {
        ...wire,
        finalState: {
          ...wire.finalState,
          holdings: { ...wire.finalState.holdings, USDC: malformed },
        },
      };
      expect(() => deserializeReport(corrupted)).toThrow(TypeError);
    }
  });

  it("rejects a stroop value that is not a string, rather than reading a rounded number", () => {
    // `RegExp.test` coerces, and `JSON.parse` has already rounded a number
    // beyond 2^53, so without the type check this stored value would be read
    // as a real position one stroop off.
    const json = reportToJSON(makeReport()).replace(
      '"1543200000"',
      "9007199254740993"
    );

    expect(() => reportFromJSON(json)).toThrow(TypeError);
  });

  it("rejects a scenario the engine would refuse, rather than carrying it", () => {
    const wire = serializeReport(makeReport());
    const corrupted = {
      ...wire,
      scenario: { ...wire.scenario, seed: "" },
    };

    expect(() => deserializeReport(corrupted)).toThrow(ScenarioValidationError);
  });
});

describe("tail and downside metrics in the wire format", () => {
  it("writes VaR, CVaR and downside deviation as stroop strings", () => {
    const wire = serializeReport(makeReport());
    expect(wire.riskMetrics.valueAtRisk).toBe("300000");
    expect(wire.riskMetrics.conditionalValueAtRisk).toBe("450000");
    expect(wire.riskMetrics.downsideDeviation).toBe("60000");
  });

  it("keeps a null Sortino or Calmar ratio as null through JSON", () => {
    const base = makeReport();
    const report: RunReport = {
      ...base,
      riskMetrics: {
        ...base.riskMetrics,
        sortinoRatio: null,
        calmarRatio: null,
      },
    };
    const restored = reportFromJSON(reportToJSON(report));
    expect(restored.riskMetrics.sortinoRatio).toBeNull();
    expect(restored.riskMetrics.calmarRatio).toBeNull();
  });

  it("round-trips a non-null Calmar ratio", () => {
    const base = makeReport();
    const report: RunReport = {
      ...base,
      riskMetrics: {
        ...base.riskMetrics,
        calmarRatio: FixedPointDecimal.fromString("-1.2500000"),
      },
    };
    const restored = reportFromJSON(reportToJSON(report));
    expect(restored.riskMetrics.calmarRatio?.toStroops()).toBe(-12500000n);
  });

  it("rejects a report whose tail metric is missing", () => {
    const wire = serializeReport(makeReport());
    const rest: Partial<SerializedRunReport["riskMetrics"]> = {
      ...wire.riskMetrics,
    };
    delete rest.conditionalValueAtRisk;
    const json = JSON.stringify({ ...wire, riskMetrics: rest });
    expect(() => reportFromJSON(json)).toThrow(TypeError);
  });
});

describe("generator state in the wire format", () => {
  it("round-trips every stream's start and end state exactly", () => {
    const restored = reportFromJSON(reportToJSON(makeReport()));

    expect(restored.generators.start).toEqual(GENERATORS_START);
    expect(restored.generators.end).toEqual(GENERATORS_END);
  });

  it("stores each state as a decimal string", () => {
    const parsed = JSON.parse(reportToJSON(makeReport()));

    expect(parsed.generators.end[STREAM_USDC]).toBe("18364758544493064721");
    expect(parsed.generators.start[STREAM_EURC]).toBe("22136");
  });

  it("keeps a report from a run that draws from no generator", () => {
    const report: RunReport = {
      ...makeReport(),
      generators: { start: {}, end: {} },
    };

    expect(deserializeReport(serializeReport(report)).generators).toEqual({
      start: {},
      end: {},
    });
  });

  it("rejects a malformed state instead of resuming another stream", () => {
    for (const malformed of ["", "0x10", "-5", "1.5", "12abc", 7]) {
      const wire = serializeReport(makeReport());
      const corrupted = {
        ...wire,
        generators: {
          ...wire.generators,
          end: { ...wire.generators.end, [STREAM_USDC]: malformed as string },
        },
      };
      expect(() => deserializeReport(corrupted)).toThrow(TypeError);
    }
  });

  it("rejects a state no generator can hold", () => {
    for (const outOfRange of ["0", "18446744073709551616"]) {
      const wire = serializeReport(makeReport());
      const corrupted = {
        ...wire,
        generators: {
          ...wire.generators,
          start: { ...wire.generators.start, [STREAM_EURC]: outOfRange },
        },
      };
      expect(() => deserializeReport(corrupted)).toThrow(RangeError);
    }
  });

  it("rejects a current-version report with no generator states", () => {
    const wire: Partial<SerializedRunReport> = serializeReport(makeReport());
    delete wire.generators;

    expect(() => deserializeReport(wire as SerializedRunReport)).toThrow(
      TypeError
    );
  });
});

// ─── JSON round-trip ─────────────────────────────────────────────────────────

describe("reportToJSON / reportFromJSON", () => {
  it("produces valid JSON and round-trips without loss", () => {
    const original = makeReport();
    const json = reportToJSON(original);

    expect(() => JSON.parse(json)).not.toThrow();

    const restored = reportFromJSON(json);
    expect(restored.finalState.totalValue.toStroops()).toBe(
      original.finalState.totalValue.toStroops()
    );
    expect(restored.eventCounts).toEqual(original.eventCounts);
    expect(restored.scenario).toEqual(original.scenario);
  });

  it("JSON contains no bigint literals (safe for all JSON parsers)", () => {
    const json = reportToJSON(makeReport());
    // BigInt JSON serialisation would either throw or produce a non-string.
    // Verify the stroop fields are quoted strings in the raw JSON.
    const parsed = JSON.parse(json);
    expect(typeof parsed.finalState.totalValue).toBe("string");
    expect(typeof parsed.riskMetrics.maxDrawdown).toBe("string");
  });
});

// ─── Version checking ────────────────────────────────────────────────────────

describe("version checking", () => {
  it("accepts the current supported version", () => {
    const wire = serializeReport(makeReport());
    expect(() => deserializeReport(wire)).not.toThrow();
  });

  it("throws UnknownReportVersionError for a future version", () => {
    const wire = serializeReport(makeReport());
    const futurewire = { ...wire, version: 99 };
    expect(() => deserializeReport(futurewire)).toThrow(
      UnknownReportVersionError
    );
  });

  it("throws UnknownReportVersionError for version 0", () => {
    const wire = serializeReport(makeReport());
    const oldWire = { ...wire, version: 0 };
    expect(() => deserializeReport(oldWire)).toThrow(UnknownReportVersionError);
  });

  it("error message names both the stored and supported versions", () => {
    const wire = serializeReport(makeReport());
    const badWire = { ...wire, version: 42 };
    try {
      deserializeReport(badWire);
      expect.fail("should have thrown");
    } catch (err) {
      expect(isUnknownReportVersionError(err)).toBe(true);
      if (isUnknownReportVersionError(err)) {
        expect(err.storedVersion).toBe(42);
        expect(err.supportedVersion).toBe(REPORT_FORMAT_VERSION);
        expect(err.message).toContain("42");
        expect(err.message).toContain(String(REPORT_FORMAT_VERSION));
      }
    }
  });

  it("does not silently misparse an unknown version", () => {
    const wire = serializeReport(makeReport());
    const badWire = { ...wire, version: REPORT_FORMAT_VERSION + 1 };
    let threw = false;
    try {
      deserializeReport(badWire);
    } catch (err) {
      threw = true;
      expect(isUnknownReportVersionError(err)).toBe(true);
    }
    expect(threw).toBe(true);
  });

  it("rejects a version 1 report, which carries no generator state", () => {
    // The shape a report took before generator state was stored. Read as the
    // current version it would resume every stream from the seed.
    const v1: Partial<SerializedRunReport> = serializeReport(makeReport());
    delete v1.generators;
    const json = JSON.stringify({ ...v1, version: 1 });

    expect(() => reportFromJSON(json)).toThrow(UnknownReportVersionError);
  });

  it("rejects a version 2 report, which carries no tail or downside metrics", () => {
    // The shape a report took before #1434 added VaR, CVaR, downside
    // deviation, Sortino and Calmar to the risk metrics.
    const wire = serializeReport(makeReport());
    const v2Metrics: Partial<SerializedRunReport["riskMetrics"]> = {
      ...wire.riskMetrics,
    };
    delete v2Metrics.valueAtRisk;
    delete v2Metrics.conditionalValueAtRisk;
    delete v2Metrics.downsideDeviation;
    delete v2Metrics.sortinoRatio;
    delete v2Metrics.calmarRatio;
    const json = JSON.stringify({
      ...wire,
      version: 2,
      riskMetrics: v2Metrics,
    });

    expect(() => reportFromJSON(json)).toThrow(UnknownReportVersionError);
  });

  it("isUnknownReportVersionError returns false for plain errors", () => {
    expect(isUnknownReportVersionError(new Error("other"))).toBe(false);
    expect(isUnknownReportVersionError("string")).toBe(false);
    expect(isUnknownReportVersionError(null)).toBe(false);
  });
});

// ─── Warm-start ──────────────────────────────────────────────────────────────

describe("buildWarmStartContext", () => {
  it("returns a context whose startingState matches the base finalState", () => {
    const base = makeReport(T0, T1, T1);
    const ctx = buildWarmStartContext(base, { newEndTimestamp: T2 });

    // Asserted from the fixture's own values, since comparing the context back
    // to the base would hold even if the context aliased the report.
    expect(ctx.startingState.timestamp).toBe(T1);
    expect(ctx.startingState.totalValue.toStroops()).toBe(1_543_200_000n);
    expect(ctx.startingState.holdings[USDC]!.toStroops()).toBe(1_005_000_000n);
    expect(ctx.startingState.holdings[EURC]!.toStroops()).toBe(502_500_000n);
  });

  it("scenario window starts at finalState.timestamp and ends at newEndTimestamp", () => {
    const base = makeReport(T0, T1, T1);
    const ctx = buildWarmStartContext(base, { newEndTimestamp: T2 });

    expect(Date.parse(ctx.scenario.window.start)).toBe(T1);
    expect(Date.parse(ctx.scenario.window.end)).toBe(T2);
  });

  it("takes the continuation start from the final state, not the base window end", () => {
    // A report may hold its state at a checkpoint before its window end, so the
    // two instants are apart here and the start has to come from the state.
    const base = makeReport(T0, T2, T1);
    const ctx = buildWarmStartContext(base, { newEndTimestamp: T2 });

    expect(Date.parse(ctx.scenario.window.start)).toBe(T1);
  });

  it("inherits the base scenario's step, assets, source, strategy and seed", () => {
    const base = makeReport();
    const ctx = buildWarmStartContext(base, { newEndTimestamp: T2 });

    expect(ctx.scenario.window.step).toBe(base.scenario.window.step);
    expect(ctx.scenario.assets).toEqual(base.scenario.assets);
    expect(ctx.scenario.source).toEqual(base.scenario.source);
    expect(ctx.scenario.strategy).toEqual(base.scenario.strategy);
    expect(ctx.scenario.seed).toBe(base.scenario.seed);
  });

  it("starts the continuation from the value the run ended on", () => {
    const base = makeReport();
    const ctx = buildWarmStartContext(base, { newEndTimestamp: T2 });

    expect(
      FixedPointDecimal.fromString(ctx.scenario.startingCapital).toStroops()
    ).toBe(base.finalState.totalValue.toStroops());
  });

  it("keeps a sub-second final timestamp in the continuation window", () => {
    // The clock holds milliseconds, so a window may start mid-second, and an
    // end offset by the same amount is what divides it evenly. Rounding the
    // start to the whole second would move it off the state it continues.
    const offset = T1 + 500;
    const base: RunReport = {
      ...makeReport(T0, T1, T1),
      finalState: makePortfolioState(
        offset,
        "100.5000000",
        "50.2500000",
        "154.3200000"
      ),
    };

    const ctx = buildWarmStartContext(base, { newEndTimestamp: T2 + 500 });

    expect(Date.parse(ctx.scenario.window.start)).toBe(offset);
  });

  it("throws RangeError if newEndTimestamp is not strictly after finalState", () => {
    const base = makeReport(T0, T1, T1);
    expect(() => buildWarmStartContext(base, { newEndTimestamp: T1 })).toThrow(
      RangeError
    );
    expect(() =>
      buildWarmStartContext(base, { newEndTimestamp: T1 - 1 })
    ).toThrow(RangeError);
  });

  it("throws RangeError when the window is not a whole number of steps", () => {
    // The run's clock rejects a window its step does not divide evenly, so a
    // context carrying one would only fail later, inside the run.
    const base = makeReport(T0, T1, T1);

    expect(() =>
      buildWarmStartContext(base, { newEndTimestamp: T1 + 3_600_000 })
    ).toThrow(RangeError);
  });

  it("carries every stream's end state for the continuation to resume from", () => {
    const base = makeReport();
    const ctx = buildWarmStartContext(base, { newEndTimestamp: T2 });

    expect(ctx.generatorStates).toEqual({
      [STREAM_USDC]: 0xfedcba9876543211n,
      [STREAM_EURC]: 0x9abcn,
    });
    expect(ctx.generatorStates).not.toBe(base.generators.end);
  });

  it("restores each stream as a generator positioned at its end state", () => {
    const ctx = buildWarmStartContext(makeReport(), { newEndTimestamp: T2 });
    const generators = restoreGenerators(ctx);

    expect(Object.keys(generators)).toEqual([STREAM_USDC, STREAM_EURC]);
    expect(generators[STREAM_USDC]!.next()).toBe(
      new XorShift64(0xfedcba9876543211n).next()
    );
    expect(generators[STREAM_EURC]!.getState()).toBe(0x9abcn);
  });

  it("throws when the final value cannot serve as a starting capital", () => {
    const wipedOut: RunReport = {
      ...makeReport(T0, T1, T1),
      finalState: makePortfolioState(T1, "0", "0", "0"),
    };

    expect(() =>
      buildWarmStartContext(wipedOut, { newEndTimestamp: T2 })
    ).toThrow(ScenarioValidationError);
  });
});

// ─── Warm-start equivalence ──────────────────────────────────────────────────
// Simulate a strategy that updates holdings by a fixed rate each step.
// Run it in one shot and via warm-start, then verify the outputs match.

function simulateRun(
  startState: ReportPortfolioState,
  scenario: Scenario
): RunReport {
  // Simple toy strategy: each day adds 0.0010000 USDC per step, no EURC change.
  const stepMs = durationToMilliseconds(scenario.window.step);
  const endTimestamp = Date.parse(scenario.window.end);
  let usdcStroops = startState.holdings[USDC]?.toStroops() ?? 0n;
  const eurcStroops = startState.holdings[EURC]?.toStroops() ?? 0n;
  const gainPerStep = 10_000n; // 0.0010000 USDC in stroops

  let rebalances = 0;
  let ts = startState.timestamp;
  while (ts + stepMs <= endTimestamp) {
    ts += stepMs;
    usdcStroops += gainPerStep;
    rebalances++;
  }

  const totalValueStroops = usdcStroops + eurcStroops;

  return {
    version: REPORT_FORMAT_VERSION,
    scenario,
    engineVersion: ENGINE_VERSION,
    riskMetrics: {
      maxDrawdown: FixedPointDecimal.fromStroops(0n),
      sharpeProxy: FixedPointDecimal.fromStroops(gainPerStep),
      volatility: FixedPointDecimal.fromStroops(0n),
      valueAtRisk: FixedPointDecimal.fromStroops(0n),
      conditionalValueAtRisk: FixedPointDecimal.fromStroops(0n),
      downsideDeviation: FixedPointDecimal.fromStroops(0n),
      sortinoRatio: null,
      calmarRatio: null,
    },
    eventCounts: {
      rebalances,
      deposits: 0,
      withdrawals: 0,
      priceFeedMisses: 0,
    },
    finalState: {
      timestamp: ts,
      holdings: {
        USDC: FixedPointDecimal.fromStroops(usdcStroops),
        EURC: FixedPointDecimal.fromStroops(eurcStroops),
      },
      totalValue: FixedPointDecimal.fromStroops(totalValueStroops),
    },
    generators: { start: {}, end: {} },
  };
}

// A path-driven toy strategy: each step moves every asset's holding by an amount
// drawn from that asset's own generator stream, so the outcome depends on where
// in each stream a run starts.
function simulateDrawingRun(
  startState: ReportPortfolioState,
  scenario: Scenario,
  generators: Record<string, XorShift64>
): RunReport {
  const stepMs = durationToMilliseconds(scenario.window.step);
  const endTimestamp = Date.parse(scenario.window.end);
  const start = snapshotStates(generators);
  const holdings: Record<string, bigint> = {};
  for (const asset of [USDC, EURC]) {
    holdings[asset] = startState.holdings[asset]?.toStroops() ?? 0n;
  }

  let steps = 0;
  let ts = startState.timestamp;
  while (ts + stepMs <= endTimestamp) {
    ts += stepMs;
    for (const asset of [USDC, EURC]) {
      const draw = generators[`price:${asset}`]!.next();
      // Signed move in (-0.5, 0.5) units, in stroops.
      holdings[asset] = holdings[asset]! + (draw % 10_000_000n) - 5_000_000n;
    }
    steps++;
  }

  return {
    version: REPORT_FORMAT_VERSION,
    scenario,
    engineVersion: ENGINE_VERSION,
    riskMetrics: makeRiskMetrics("0", "0", "0"),
    eventCounts: makeEventCounts({ rebalances: steps }),
    finalState: {
      timestamp: ts,
      holdings: {
        USDC: FixedPointDecimal.fromStroops(holdings[USDC]!),
        EURC: FixedPointDecimal.fromStroops(holdings[EURC]!),
      },
      totalValue: FixedPointDecimal.fromStroops(
        holdings[USDC]! + holdings[EURC]!
      ),
    },
    generators: { start, end: snapshotStates(generators) },
  };
}

function snapshotStates(
  generators: Record<string, XorShift64>
): GeneratorStates {
  const states: Record<string, bigint> = {};
  for (const [stream, generator] of Object.entries(generators)) {
    states[stream] = generator.getState();
  }
  return states;
}

// Fresh generators for a run, one per asset, seeded the way generateGbmPaths
// seeds its paths.
function seededGenerators(): Record<string, XorShift64> {
  return {
    [STREAM_USDC]: new XorShift64(derivePathSeed(932n, 0)),
    [STREAM_EURC]: new XorShift64(derivePathSeed(932n, 1)),
  };
}

describe("warm-start equivalence", () => {
  const T3 = T2 + 86_400_000; // +3 days from T0

  it("a warm-started continuation produces the same final state as an uninterrupted run", () => {
    // `simulateRun` adds a constant per step and draws nothing, so this covers
    // portfolio-state continuity on its own. Generator continuity is covered by
    // the path-driven test below.
    const initialState: ReportPortfolioState = makePortfolioState(
      T0,
      "100",
      "50",
      "150"
    );

    // Uninterrupted full run T0 → T3
    const fullScenario = makeScenario(T0, T3);
    const fullReport = simulateRun(initialState, fullScenario);

    // Split run: T0 → T2, then warm-start T2 → T3
    const firstHalfScenario = makeScenario(T0, T2);
    const firstHalfReport = simulateRun(initialState, firstHalfScenario);

    const ctx = buildWarmStartContext(firstHalfReport, { newEndTimestamp: T3 });
    const secondHalfReport = simulateRun(ctx.startingState, ctx.scenario);

    const merged = mergeReports(firstHalfReport, secondHalfReport, {
      newEndTimestamp: T3,
      mergeEventCounts: true,
    });

    // Final USDC holdings must match exactly
    expect(merged.finalState.holdings[USDC]!.toStroops()).toBe(
      fullReport.finalState.holdings[USDC]!.toStroops()
    );

    // Total portfolio value must match exactly
    expect(merged.finalState.totalValue.toStroops()).toBe(
      fullReport.finalState.totalValue.toStroops()
    );

    // Rebalance counts must add up
    expect(merged.eventCounts.rebalances).toBe(
      fullReport.eventCounts.rebalances
    );
  });

  it("a warm-started path-driven run matches an uninterrupted run over the same window", () => {
    const initialState = makePortfolioState(T0, "100", "50", "150");

    const fullReport = simulateDrawingRun(
      initialState,
      makeScenario(T0, T3),
      seededGenerators()
    );

    const firstHalf = simulateDrawingRun(
      initialState,
      makeScenario(T0, T2),
      seededGenerators()
    );
    const ctx = buildWarmStartContext(firstHalf, { newEndTimestamp: T3 });
    const secondHalf = simulateDrawingRun(
      ctx.startingState,
      ctx.scenario,
      restoreGenerators(ctx)
    );
    const merged = mergeReports(firstHalf, secondHalf, { newEndTimestamp: T3 });

    for (const asset of [USDC, EURC]) {
      expect(merged.finalState.holdings[asset]!.toStroops()).toBe(
        fullReport.finalState.holdings[asset]!.toStroops()
      );
    }
    expect(merged.finalState.totalValue.toStroops()).toBe(
      fullReport.finalState.totalValue.toStroops()
    );
    expect(merged.generators).toEqual(fullReport.generators);
  });

  it("a continuation that restarts its streams from the seed diverges and is refused", () => {
    // What every warm start did before generator state was stored: the result
    // differs from the uninterrupted run, and the merge now says so.
    const initialState = makePortfolioState(T0, "100", "50", "150");
    const fullReport = simulateDrawingRun(
      initialState,
      makeScenario(T0, T3),
      seededGenerators()
    );
    const firstHalf = simulateDrawingRun(
      initialState,
      makeScenario(T0, T2),
      seededGenerators()
    );
    const ctx = buildWarmStartContext(firstHalf, { newEndTimestamp: T3 });
    const restarted = simulateDrawingRun(
      ctx.startingState,
      ctx.scenario,
      seededGenerators()
    );

    expect(restarted.finalState.totalValue.toStroops()).not.toBe(
      fullReport.finalState.totalValue.toStroops()
    );
    expect(() =>
      mergeReports(firstHalf, restarted, { newEndTimestamp: T3 })
    ).toThrow(/generator state for stream "price:USDC"/);
  });

  const GENERATOR_MISMATCHES: Array<[string, GeneratorStates]> = [
    [
      "a differing state",
      { [STREAM_USDC]: 0xfedcba9876543211n, [STREAM_EURC]: 0x9abdn },
    ],
    ["a missing stream", { [STREAM_USDC]: 0xfedcba9876543211n }],
    ["an extra stream", { ...GENERATORS_END, "price:XLM": 0x1n }],
    [
      "another path's states",
      { [STREAM_USDC]: 0x9abcn, [STREAM_EURC]: 0xfedcba9876543211n },
    ],
  ];

  it.each(GENERATOR_MISMATCHES)(
    "mergeReports rejects a continuation whose generator start has %s",
    (_case, start) => {
      const base = makeReport(T0, T1, T1);
      const continuation = continueFrom(base, T2);
      const mismatched: RunReport = {
        ...continuation,
        generators: { ...continuation.generators, start },
      };

      expect(() =>
        mergeReports(base, mismatched, { newEndTimestamp: T2 })
      ).toThrow(/generator state/);
    }
  );

  it("merged report spans both runs' generator states", () => {
    const base = makeReport(T0, T1, T1);
    const continuation = continueFrom(base, T2);

    const merged = mergeReports(base, continuation, { newEndTimestamp: T2 });

    expect(merged.generators.start).toEqual(GENERATORS_START);
    expect(merged.generators.end).toEqual(continuation.generators.end);
  });

  it("merged scenario spans the full window", () => {
    const initialState = makePortfolioState(T0, "100", "50", "150");
    const firstReport = simulateRun(initialState, makeScenario(T0, T1));
    const ctx = buildWarmStartContext(firstReport, { newEndTimestamp: T2 });
    const secondReport = simulateRun(ctx.startingState, ctx.scenario);

    const merged = mergeReports(firstReport, secondReport, {
      newEndTimestamp: T2,
    });

    expect(Date.parse(merged.scenario.window.start)).toBe(T0);
    expect(Date.parse(merged.scenario.window.end)).toBe(T2);
    expect(merged.scenario.window.step).toBe(STEP);
  });

  it("mergeReports with mergeEventCounts=false uses continuation counts only", () => {
    const initialState = makePortfolioState(T0, "100", "50", "150");
    const firstReport = simulateRun(initialState, makeScenario(T0, T1));
    const ctx = buildWarmStartContext(firstReport, { newEndTimestamp: T2 });
    const secondReport = simulateRun(ctx.startingState, ctx.scenario);

    const merged = mergeReports(firstReport, secondReport, {
      newEndTimestamp: T2,
      mergeEventCounts: false,
    });

    expect(merged.eventCounts.rebalances).toBe(
      secondReport.eventCounts.rebalances
    );
  });

  it("mergeReports keeps the deeper of the two drawdowns", () => {
    // Drawdowns in this report are non-negative magnitudes, so the deeper one
    // is the larger value. Asserted from both orderings so that always
    // favouring the base or always favouring the continuation cannot pass.
    const drawdownOf = (report: RunReport, drawdown: string): RunReport => ({
      ...report,
      riskMetrics: makeRiskMetrics(drawdown, "0", "0"),
    });

    const base = makeReport(T0, T1, T1);
    const shallowBase = drawdownOf(base, "0.0200000");
    const deepBase = drawdownOf(base, "0.3000000");
    const continuation = drawdownOf(continueFrom(base, T2), "0.1000000");

    expect(
      mergeReports(shallowBase, continuation, {
        newEndTimestamp: T2,
      }).riskMetrics.maxDrawdown.toStroops()
    ).toBe(1_000_000n);

    expect(
      mergeReports(deepBase, continuation, {
        newEndTimestamp: T2,
      }).riskMetrics.maxDrawdown.toStroops()
    ).toBe(3_000_000n);
  });

  it("mergeReports throws RangeError when continuation start != base final timestamp", () => {
    const base = makeReport(T0, T1, T1);
    const ctx = buildWarmStartContext(base, { newEndTimestamp: T2 });
    // The window starts at T0 rather than at the base's final timestamp. The
    // capital is the base's, so only the start is wrong.
    const badContinuation: RunReport = {
      ...makeReport(T1, T2, T2),
      scenario: {
        ...ctx.scenario,
        window: { ...ctx.scenario.window, start: toIsoInstant(T0) },
      },
    };

    expect(() =>
      mergeReports(base, badContinuation, { newEndTimestamp: T2 })
    ).toThrow(RangeError);
  });

  it("mergeReports throws RangeError when the continuation started from another capital", () => {
    const base = makeReport(T0, T1, T1);

    expect(() =>
      mergeReports(base, continueFrom(base, T2, { startingCapital: "100" }), {
        newEndTimestamp: T2,
      })
    ).toThrow(RangeError);
  });

  it("mergeReports throws RangeError when the continuation's state predates its window end", () => {
    const base = makeReport(T0, T1, T1);
    // The window reaches T2, but the state is from T1, so the merged report
    // would claim coverage it holds no final state for.
    const truncated: RunReport = {
      ...continueFrom(base, T2),
      finalState: makePortfolioState(
        T1,
        "100.5000000",
        "50.2500000",
        "154.3200000"
      ),
    };

    expect(() =>
      mergeReports(base, truncated, { newEndTimestamp: T2 })
    ).toThrow(RangeError);
  });

  it("mergeReports sums event counts when mergeEventCounts is omitted", () => {
    // The documented default, so omitting the option cannot silently drop the
    // base's counts from a report that spans its window.
    const base = makeReport(T0, T1, T1);
    const continuation = continueFrom(base, T2);

    const merged = mergeReports(base, continuation, { newEndTimestamp: T2 });

    expect(merged.eventCounts.rebalances).toBe(
      base.eventCounts.rebalances + continuation.eventCounts.rebalances
    );
  });

  it("mergeReports compares window instants, not their string spelling", () => {
    // The schema accepts both `...T00:00:00Z` and `...T00:00:00.000Z` for the
    // same moment, so a stricter continuation must still merge.
    const base = makeReport(T0, T1, T1);
    const millisContinuation = continueFrom(base, T2, {
      window: {
        ...makeScenario(T1, T2).window,
        start: new Date(T1).toISOString(),
      },
    });

    expect(() =>
      mergeReports(base, millisContinuation, { newEndTimestamp: T2 })
    ).not.toThrow();
  });

  it("mergeReports throws RangeError when the continuation ends before the requested end", () => {
    const firstReport = simulateRun(
      makePortfolioState(T0, "100", "50", "150"),
      makeScenario(T0, T1)
    );
    const ctx = buildWarmStartContext(firstReport, { newEndTimestamp: T2 });
    // One hour short of the requested end, so the continuation does not cover
    // the window it is being merged into.
    const shortContinuation = simulateRun(ctx.startingState, {
      ...ctx.scenario,
      window: { ...ctx.scenario.window, end: toIsoInstant(T2 - 3_600_000) },
    });

    expect(() =>
      mergeReports(firstReport, shortContinuation, { newEndTimestamp: T2 })
    ).toThrow(RangeError);
  });

  it("mergeReports accepts a continuation that starts mid-second", () => {
    // An end offset by the same amount is what makes such a window a whole
    // number of steps, so this is the shape a real mid-second run takes.
    const offset = T1 + 500;
    const end = T2 + 500;
    const base: RunReport = {
      ...makeReport(T0, T1, T1),
      finalState: makePortfolioState(
        offset,
        "100.5000000",
        "50.2500000",
        "154.3200000"
      ),
    };

    expect(() =>
      mergeReports(base, continueFrom(base, end), { newEndTimestamp: end })
    ).not.toThrow();
  });

  it("mergeReports throws RangeError when the engine version changed mid-run", () => {
    const base = makeReport(T0, T1, T1);
    const continuation: RunReport = {
      ...continueFrom(base, T2),
      engineVersion: "0.2.0",
    };

    expect(() =>
      mergeReports(base, continuation, { newEndTimestamp: T2 })
    ).toThrow(RangeError);
  });

  // Every field `runConfigMismatch` compares, so a guard cannot be dropped
  // without a test failing. The two `strategy.params` rows cover a differing
  // value and a differing key count. The two `assets` rows cover a shorter set
  // and a reordered one of equal length, since asset order is part of the
  // scenario. Each row names the field in the message, so a row cannot pass on
  // an earlier guard instead of the one it is about.
  const CONFIG_MISMATCHES: Array<[string, Partial<Scenario>]> = [
    ["seed", { seed: "another-seed" }],
    ["source.price", { source: { price: "defillama", rate: "blend" } }],
    ["source.rate", { source: { price: "horizon", rate: "defindex" } }],
    [
      "strategy.id",
      {
        strategy: {
          id: "momentum",
          version: "1",
          params: { targetLeverage: "2", neutralityBandBps: "50" },
        },
      },
    ],
    [
      "strategy.version",
      {
        strategy: {
          id: "delta-neutral",
          version: "2",
          params: { targetLeverage: "2", neutralityBandBps: "50" },
        },
      },
    ],
    [
      "strategy.params",
      {
        strategy: {
          id: "delta-neutral",
          version: "1",
          params: { targetLeverage: "3", neutralityBandBps: "50" },
        },
      },
    ],
    [
      "strategy.params",
      {
        strategy: {
          id: "delta-neutral",
          version: "1",
          params: { targetLeverage: "2" },
        },
      },
    ],
    ["assets", { assets: [USDC] }],
    ["assets", { assets: [EURC, USDC] }],
  ];

  it.each(CONFIG_MISMATCHES)(
    "mergeReports throws RangeError when %s changed mid-run",
    (_field, overrides) => {
      const base = makeReport(T0, T1, T1);
      const continuation = continueFrom(base, T2, overrides);

      expect(() =>
        mergeReports(base, continuation, { newEndTimestamp: T2 })
      ).toThrow(new RegExp(_field.replace(/[.]/g, "\\.")));
    }
  );

  it("mergeReports treats a reordered params block as the same config", () => {
    const base = makeReport(T0, T1, T1);
    const reordered = continueFrom(base, T2, {
      strategy: {
        ...makeScenario(T1, T2).strategy!,
        params: { neutralityBandBps: "50", targetLeverage: "2" },
      },
    });

    expect(() =>
      mergeReports(base, reordered, { newEndTimestamp: T2 })
    ).not.toThrow();
  });

  it("mergeReports throws RangeError when the step changed mid-run", () => {
    const base = makeReport(T0, T1, T1);
    const ctx = buildWarmStartContext(base, { newEndTimestamp: T2 });
    const continuation: RunReport = {
      ...continueFrom(base, T2),
      scenario: {
        ...ctx.scenario,
        window: { ...ctx.scenario.window, step: "PT12H" },
      },
    };

    expect(() =>
      mergeReports(base, continuation, { newEndTimestamp: T2 })
    ).toThrow(/window\.step/);
  });

  it("warm-start preserves holdings of all assets, not just USDC", () => {
    const initialState = makePortfolioState(T0, "200", "100", "300");
    const firstReport = simulateRun(initialState, makeScenario(T0, T1));
    const ctx = buildWarmStartContext(firstReport, { newEndTimestamp: T2 });

    // EURC holdings must be carried into the continuation unchanged, asserted
    // as a value rather than as the same object the report holds.
    expect(ctx.startingState.holdings[EURC]!.toStroops()).toBe(1_000_000_000n);
    expect(ctx.startingState.holdings[USDC]!.toStroops()).toBe(2_000_010_000n);
  });
});

// ─── Report carries full reproduction data ───────────────────────────────────

describe("report completeness", () => {
  it("serialized report contains all scenario fields", () => {
    const report = makeReport();
    const wire = serializeReport(report);

    // Every field against a value, since a presence check would pass even if
    // the serializer wrote one field from another.
    expect(wire.scenario.schemaVersion).toBe(SCENARIO_SCHEMA_VERSION);
    expect(wire.scenario.window).toEqual({
      start: toIsoInstant(T0),
      end: toIsoInstant(T1),
      step: STEP,
    });
    expect(wire.scenario.assets).toEqual([USDC, EURC]);
    expect(wire.scenario.source).toEqual({ price: "horizon", rate: "blend" });
    expect(wire.scenario.startingCapital).toBe("150");
    expect(wire.scenario.strategy).toEqual({
      id: "delta-neutral",
      version: "1",
      params: { targetLeverage: "2", neutralityBandBps: "50" },
    });
    expect(wire.scenario.seed).toBe("report-tests");
    expect(wire.engineVersion).toBe(ENGINE_VERSION);
  });

  it("report version matches REPORT_FORMAT_VERSION constant", () => {
    // Pinned to the literal, so bumping the constant without a deliberate
    // change to the wire format cannot pass unnoticed.
    const report = makeReport();
    expect(report.version).toBe(3);

    const wire = serializeReport(report);
    expect(wire.version).toBe(3);
  });

  it("holds all four event-count categories", () => {
    // Asserted through the round trip, since reading the fixture back would
    // pass even if the serializer dropped a category.
    const restored = deserializeReport(
      serializeReport({
        ...makeReport(),
        eventCounts: makeEventCounts({
          rebalances: 3,
          deposits: 1,
          withdrawals: 2,
          priceFeedMisses: 4,
        }),
      })
    );

    expect(restored.eventCounts).toEqual({
      rebalances: 3,
      deposits: 1,
      withdrawals: 2,
      priceFeedMisses: 4,
    });
  });
});
