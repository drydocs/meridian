import { describe, expect, it } from "vitest";
import {
  PROTOCOL_RISK_CATEGORIES,
  PROTOCOL_RISK_SEVERITIES,
  ProtocolRiskSignalValidationError,
  filterProtocolRiskSignals,
  parseProtocolRiskSignals,
} from "./index";
import type { ProtocolRiskSignal } from "./index";

const NOW = 1_700_000_000_000;

const signal = (
  overrides: Partial<ProtocolRiskSignal> = {}
): ProtocolRiskSignal => ({
  id: "sig-1",
  protocolId: "blend",
  category: "governance",
  severity: "high",
  timestamp: NOW - 1_000,
  source: "governance-forum",
  description: "Proposal to raise the pool's collateral factor",
  ...overrides,
});

function parseError(input: unknown): ProtocolRiskSignalValidationError {
  try {
    parseProtocolRiskSignals(input, { now: NOW });
  } catch (error) {
    if (error instanceof ProtocolRiskSignalValidationError) return error;
    throw error;
  }
  throw new Error("expected validation to fail");
}

describe("parseProtocolRiskSignals", () => {
  it("returns valid signals unchanged and in input order", () => {
    const signals = [
      signal({ id: "b" }),
      signal({ id: "a", protocolId: "defindex", category: "review" }),
    ];
    expect(parseProtocolRiskSignals(signals, { now: NOW })).toEqual(signals);
  });

  it("accepts an empty list", () => {
    expect(parseProtocolRiskSignals([], { now: NOW })).toEqual([]);
  });

  it.each(PROTOCOL_RISK_CATEGORIES)("accepts category %s", (category) => {
    const signals = [signal({ category })];
    expect(parseProtocolRiskSignals(signals, { now: NOW })).toEqual(signals);
  });

  it.each(PROTOCOL_RISK_SEVERITIES)("accepts severity %s", (severity) => {
    const signals = [signal({ severity })];
    expect(parseProtocolRiskSignals(signals, { now: NOW })).toEqual(signals);
  });

  it.each([
    ["an unknown category", "category", "rumour"],
    ["an unknown severity", "severity", "urgent"],
    ["an empty description", "description", ""],
    ["a whitespace-only description", "description", " \n\t"],
    ["an empty id", "id", ""],
    ["an empty protocol id", "protocolId", ""],
    ["an empty source", "source", ""],
    ["a timestamp in the future", "timestamp", NOW + 1],
    ["a fractional timestamp", "timestamp", 1.5],
    ["a negative timestamp", "timestamp", -1],
    ["a NaN timestamp", "timestamp", Number.NaN],
    ["a string timestamp", "timestamp", "2023-11-14T22:13:20Z"],
  ])("rejects %s", (_case, field, value) => {
    const error = parseError([
      signal({ id: "valid" }),
      { ...signal(), [field]: value },
    ]);

    expect(error.name).toBe("ProtocolRiskSignalValidationError");
    expect(error.issues.map((issue) => issue.path)).toEqual([[1, field]]);
    expect(error.message).toContain(`1.${field}: `);
  });

  it("accepts a timestamp equal to now", () => {
    const signals = [signal({ timestamp: NOW })];
    expect(parseProtocolRiskSignals(signals, { now: NOW })).toEqual(signals);
  });

  it("rejects duplicate ids, even across protocols", () => {
    const error = parseError([
      signal({ id: "dup" }),
      signal({ id: "other" }),
      signal({ id: "dup", protocolId: "defindex" }),
    ]);

    expect(error.issues.map((issue) => issue.path)).toEqual([[2, "id"]]);
    expect(error.message).toContain('duplicate signal id "dup"');
  });

  it("reports a future timestamp and a duplicate id together", () => {
    const error = parseError([signal(), signal({ timestamp: NOW + 1 })]);

    expect(error.issues.map((issue) => issue.path)).toEqual([
      [1, "timestamp"],
      [1, "id"],
    ]);
  });

  it("rejects missing fields, unknown fields and input that is not a list", () => {
    const incomplete = { ...signal(), description: undefined };
    expect(parseError([incomplete]).message).toContain("0.description: ");
    expect(parseError([{ ...signal(), url: "x" }]).message).toContain("url");
    expect(parseError(signal()).message).toContain("(root): ");
  });

  it.each([Number.NaN, Infinity])("rejects now = %s", (now) => {
    expect(() => parseProtocolRiskSignals([signal()], { now })).toThrow(
      RangeError
    );
  });
});

describe("filterProtocolRiskSignals", () => {
  const signals = [
    signal({ id: "blend-300", timestamp: 300 }),
    signal({ id: "defindex-200", protocolId: "defindex", timestamp: 200 }),
    signal({ id: "blend-100", timestamp: 100 }),
  ];
  const ids = (filter: Parameters<typeof filterProtocolRiskSignals>[1]) =>
    filterProtocolRiskSignals(signals, filter).map(({ id }) => id);

  it("filters by protocol, keeping input order", () => {
    expect(ids({ protocolId: "blend" })).toEqual(["blend-300", "blend-100"]);
    expect(ids({ protocolId: "unknown" })).toEqual([]);
  });

  it("filters by a time window that includes both ends", () => {
    expect(ids({ from: 100, to: 200 })).toEqual(["defindex-200", "blend-100"]);
    expect(ids({ from: 101, to: 199 })).toEqual([]);
    expect(ids({ from: 200, to: 200 })).toEqual(["defindex-200"]);
  });

  it("leaves an omitted bound open", () => {
    expect(ids({ from: 200 })).toEqual(["blend-300", "defindex-200"]);
    expect(ids({ to: 200 })).toEqual(["defindex-200", "blend-100"]);
  });

  it("combines protocol and time window", () => {
    expect(ids({ protocolId: "blend", from: 200, to: 300 })).toEqual([
      "blend-300",
    ]);
  });

  it("returns every signal for an empty filter", () => {
    expect(ids({})).toEqual(["blend-300", "defindex-200", "blend-100"]);
  });

  it.each([{ from: 2, to: 1 }, { from: Number.NaN }, { to: Number.NaN }])(
    "rejects the window %o",
    (window) => {
      expect(() => filterProtocolRiskSignals(signals, window)).toThrow(
        RangeError
      );
    }
  );
});
