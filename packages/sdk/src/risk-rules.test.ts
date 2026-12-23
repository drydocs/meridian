import { describe, expect, it } from "vitest";
import { ValidationError } from "./errors.js";
import {
  createThresholdRule,
  createThresholdRuleSet,
  evaluateThresholdRules,
  validateThresholdRules,
  type ThresholdRule,
} from "./risk-rules.js";

function rule(overrides: Partial<ThresholdRule> = {}): ThresholdRule {
  return {
    id: "drawdown-warning",
    metric: "drawdown",
    comparison: "above",
    limit: 0.2,
    severity: "warning",
    ...overrides,
  };
}

describe("threshold rule validation", () => {
  it("creates a frozen rule when valid", () => {
    const input = rule();
    const created = createThresholdRule(input);
    expect(created).toEqual(input);
    expect(created).not.toBe(input);
    expect(Object.isFrozen(created)).toBe(true);
  });

  it("rejects an unknown metric", () => {
    const bad = { ...rule(), metric: "sharpe" } as unknown as ThresholdRule;
    expect(() => createThresholdRule(bad)).toThrow(ValidationError);
    expect(() => validateThresholdRules([bad])).toThrow(/unknown risk metric/);
  });

  it("rejects non-finite limits", () => {
    for (const limit of [Number.NaN, Infinity, -Infinity]) {
      expect(() => createThresholdRule(rule({ limit }))).toThrow(
        ValidationError
      );
      expect(() => createThresholdRule(rule({ limit }))).toThrow(/finite/);
    }
  });

  it("rejects duplicate rule ids", () => {
    const rules = [rule(), rule({ metric: "volatility" })];
    expect(() => createThresholdRuleSet(rules)).toThrow(ValidationError);
    expect(() => validateThresholdRules(rules)).toThrow(/duplicate/);
  });

  it("accepts a valid rule set", () => {
    const rules = [
      rule(),
      rule({
        id: "vol-low",
        metric: "volatility",
        comparison: "below",
        limit: 1,
      }),
    ];
    expect(validateThresholdRules(rules)).toBeUndefined();
    expect(createThresholdRuleSet(rules)).toHaveLength(2);
  });
});

describe("evaluateThresholdRules", () => {
  it("breaches above rules only when the value is strictly above the limit", () => {
    const rules = [rule({ limit: 10, comparison: "above" })];
    expect(evaluateThresholdRules(rules, { drawdown: 11 })).toEqual([
      {
        ruleId: "drawdown-warning",
        metric: "drawdown",
        comparison: "above",
        value: 11,
        limit: 10,
        severity: "warning",
      },
    ]);
    expect(evaluateThresholdRules(rules, { drawdown: 10 })).toEqual([]);
    expect(evaluateThresholdRules(rules, { drawdown: 9 })).toEqual([]);
  });

  it("breaches below rules only when the value is strictly below the limit", () => {
    const rules = [
      rule({
        id: "concentration-low",
        metric: "concentration",
        comparison: "below",
        limit: 0.5,
        severity: "critical",
      }),
    ];
    expect(evaluateThresholdRules(rules, { concentration: 0.4 })).toEqual([
      {
        ruleId: "concentration-low",
        metric: "concentration",
        comparison: "below",
        value: 0.4,
        limit: 0.5,
        severity: "critical",
      },
    ]);
    expect(evaluateThresholdRules(rules, { concentration: 0.5 })).toEqual([]);
    expect(evaluateThresholdRules(rules, { concentration: 0.6 })).toEqual([]);
  });

  it("returns every breach and skips metrics with no value", () => {
    const rules = [
      rule({ id: "dd", metric: "drawdown", limit: 0.1 }),
      rule({ id: "missing", metric: "volatility", limit: 0.5 }),
      rule({
        id: "lev",
        metric: "leverage",
        comparison: "above",
        limit: 2,
        severity: "critical",
      }),
    ];
    const values = { drawdown: 0.2, leverage: 3 };
    const snapshot = { ...values };
    const breaches = evaluateThresholdRules(rules, values);
    expect(breaches.map((b) => b.ruleId)).toEqual(["dd", "lev"]);
    expect(breaches[1]).toMatchObject({
      metric: "leverage",
      value: 3,
      limit: 2,
      severity: "critical",
    });
    expect(values).toEqual(snapshot);
    expect(rules).toHaveLength(3);
  });

  it("has no side effects and returns a new list each call", () => {
    const rules = Object.freeze([
      Object.freeze(rule({ id: "dd", limit: 0.1 })),
    ]);
    const first = evaluateThresholdRules(rules, { drawdown: 0.2 });
    const second = evaluateThresholdRules(rules, { drawdown: 0.2 });
    expect(first).toEqual(second);
    expect(first).not.toBe(second);
  });

  it("rejects invalid rules during evaluation", () => {
    const bad = { ...rule(), metric: "nope" } as unknown as ThresholdRule;
    expect(() => evaluateThresholdRules([bad], { drawdown: 1 })).toThrow(
      ValidationError
    );
  });
});
