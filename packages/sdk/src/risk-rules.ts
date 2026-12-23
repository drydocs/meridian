/**
 * Typed threshold rules for risk alerts (#1776).
 *
 * A threshold rule describes one user tolerance: which risk metric to watch,
 * whether a breach is a value above or below the limit, the limit itself and
 * how severe the breach is. Rules are data, so the engine and the app validate
 * and evaluate them the same way.
 *
 * Evaluation is pure: it reads the rules and metric values and returns every
 * breach. It does not store state or deliver notifications.
 */
import { ValidationError } from "./errors.js";

/** Risk metrics that a threshold rule can watch. */
export const RISK_METRICS = [
  "drawdown",
  "volatility",
  "leverage",
  "concentration",
  "weightDrift",
] as const;

export type RiskMetric = (typeof RISK_METRICS)[number];

/** Direction of a breach: strictly above or strictly below the limit. */
export type ThresholdComparison = "above" | "below";

/** How urgent a breach is. Matches the notification severity vocabulary. */
export type AlertSeverity = "info" | "warning" | "critical";

/** One threshold rule for one risk metric. */
export interface ThresholdRule {
  /** Unique id within a rule set. */
  readonly id: string;
  /** Risk metric the rule watches. */
  readonly metric: RiskMetric;
  /** Breach direction. Equality at the limit is never a breach. */
  readonly comparison: ThresholdComparison;
  /** Finite numeric limit for the metric. */
  readonly limit: number;
  /** Severity reported when the rule breaches. */
  readonly severity: AlertSeverity;
}

/** A rule and the metric value that breached it. */
export interface ThresholdBreach {
  readonly ruleId: string;
  readonly metric: RiskMetric;
  readonly comparison: ThresholdComparison;
  readonly value: number;
  readonly limit: number;
  readonly severity: AlertSeverity;
}

/** Metric values to evaluate. Omitted metrics do not produce breaches. */
export type RiskMetricValues = Readonly<Partial<Record<RiskMetric, number>>>;

const RISK_METRIC_SET: ReadonlySet<string> = new Set(RISK_METRICS);
const COMPARISONS: ReadonlySet<string> = new Set(["above", "below"]);
const SEVERITIES: ReadonlySet<string> = new Set([
  "info",
  "warning",
  "critical",
]);

/**
 * Creates a validated, frozen threshold rule.
 *
 * @throws {ValidationError} when the rule has an unknown metric, an unknown
 *   comparison or severity, or a non-finite limit.
 */
export function createThresholdRule(rule: ThresholdRule): ThresholdRule {
  validateThresholdRule(rule);
  return Object.freeze({ ...rule });
}

/**
 * Creates a validated, frozen rule set, rejecting duplicate rule ids.
 *
 * @throws {ValidationError} when any rule is invalid or two rules share an id.
 */
export function createThresholdRuleSet(
  rules: readonly ThresholdRule[]
): readonly ThresholdRule[] {
  validateThresholdRules(rules);
  return Object.freeze(rules.map((rule) => Object.freeze({ ...rule })));
}

/**
 * Validates a rule set and rejects invalid rules and duplicate rule ids.
 *
 * @throws {ValidationError} when any rule is invalid or two rules share an id.
 */
export function validateThresholdRules(rules: readonly ThresholdRule[]): void {
  const seenIds = new Set<string>();
  for (const rule of rules) {
    validateThresholdRule(rule);
    if (seenIds.has(rule.id)) {
      throw new ValidationError(`duplicate threshold rule id "${rule.id}"`, {
        details: { ruleId: rule.id },
      });
    }
    seenIds.add(rule.id);
  }
}

/**
 * Evaluates every rule against the supplied metric values and returns all
 * breaches in rule declaration order. `above` breaches when `value > limit`,
 * `below` breaches when `value < limit`; equality at the limit is not a breach.
 * Rules for metrics with no supplied value are skipped.
 *
 * Pure: inputs are not modified and no notifications are sent.
 *
 * @throws {ValidationError} when the rule set is invalid.
 */
export function evaluateThresholdRules(
  rules: readonly ThresholdRule[],
  values: RiskMetricValues
): readonly ThresholdBreach[] {
  validateThresholdRules(rules);

  const breaches: ThresholdBreach[] = [];
  for (const rule of rules) {
    const value = values[rule.metric];
    if (value === undefined) continue;

    const breached =
      rule.comparison === "above" ? value > rule.limit : value < rule.limit;
    if (!breached) continue;

    breaches.push({
      ruleId: rule.id,
      metric: rule.metric,
      comparison: rule.comparison,
      value,
      limit: rule.limit,
      severity: rule.severity,
    });
  }
  return breaches;
}

function validateThresholdRule(rule: ThresholdRule): void {
  if (typeof rule.id !== "string" || rule.id.length === 0) {
    throw new ValidationError("threshold rule id must be a non-empty string", {
      details: { ruleId: rule.id },
    });
  }
  if (!RISK_METRIC_SET.has(rule.metric)) {
    throw new ValidationError(`unknown risk metric "${String(rule.metric)}"`, {
      details: { ruleId: rule.id, metric: rule.metric },
    });
  }
  if (!COMPARISONS.has(rule.comparison)) {
    throw new ValidationError(
      `unknown threshold comparison "${String(rule.comparison)}"`,
      { details: { ruleId: rule.id, comparison: rule.comparison } }
    );
  }
  if (!Number.isFinite(rule.limit)) {
    throw new ValidationError(
      `threshold limit must be a finite number, received ${String(rule.limit)}`,
      { details: { ruleId: rule.id, limit: rule.limit } }
    );
  }
  if (!SEVERITIES.has(rule.severity)) {
    throw new ValidationError(
      `unknown alert severity "${String(rule.severity)}"`,
      { details: { ruleId: rule.id, severity: rule.severity } }
    );
  }
}
