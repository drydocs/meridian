import { z } from "zod";
import { formatScenarioError } from "./scenario";
import type { SimulationTimestamp } from "./types";

export const PROTOCOL_RISK_CATEGORIES = [
  "governance",
  "review",
  "onchain-anomaly",
] as const;
export type ProtocolRiskCategory = (typeof PROTOCOL_RISK_CATEGORIES)[number];

/** Ordered from least to most severe. */
export const PROTOCOL_RISK_SEVERITIES = [
  "low",
  "medium",
  "high",
  "critical",
] as const;
export type ProtocolRiskSeverity = (typeof PROTOCOL_RISK_SEVERITIES)[number];

function nonBlankString(field: string) {
  return z.string().regex(/\S/, { message: `${field} must not be empty` });
}

/**
 * Shape of one protocol risk signal. The checks that need more than a single
 * signal, future timestamps and duplicate ids, are in
 * {@link parseProtocolRiskSignals}.
 */
export const ProtocolRiskSignalSchema = z
  .object({
    /** Unique within a set of signals. */
    id: nonBlankString("id"),
    /**
     * Free-form rather than limited to Meridian's own protocol ids, because a
     * position can also depend on protocols Meridian does not integrate.
     */
    protocolId: nonBlankString("protocolId"),
    category: z.enum(PROTOCOL_RISK_CATEGORIES),
    severity: z.enum(PROTOCOL_RISK_SEVERITIES),
    /** Epoch milliseconds, the same unit as the simulation clock. */
    timestamp: z
      .number()
      .int({ message: "timestamp must be whole epoch milliseconds" })
      .nonnegative({ message: "timestamp must be >= 0" }),
    /** Label of where the signal came from. */
    source: nonBlankString("source"),
    description: nonBlankString("description"),
  })
  .strict();

export type ProtocolRiskSignal = z.infer<typeof ProtocolRiskSignalSchema>;

export class ProtocolRiskSignalValidationError extends Error {
  readonly issues: z.ZodError["issues"];

  constructor(error: z.ZodError) {
    super(formatScenarioError(error));
    this.name = "ProtocolRiskSignalValidationError";
    this.issues = error.issues;
  }
}

export interface ParseProtocolRiskSignalsOptions {
  /**
   * Signals after this instant are rejected as being in the future. Required
   * instead of defaulting to the system clock, so that the same input always
   * gives the same result.
   */
  readonly now: SimulationTimestamp;
}

/**
 * Validates an untrusted list of signals and returns them in input order.
 *
 * @throws ProtocolRiskSignalValidationError naming each invalid field by its
 *   position in the list, e.g. `1.category`.
 * @throws RangeError when `now` is not a finite number.
 */
export function parseProtocolRiskSignals(
  input: unknown,
  { now }: ParseProtocolRiskSignalsOptions
): ProtocolRiskSignal[] {
  // Every comparison with NaN is false, which would disable the future check.
  if (!Number.isFinite(now)) {
    throw new RangeError(`now must be a finite number, got ${now}`);
  }

  const schema = z
    .array(ProtocolRiskSignalSchema)
    .superRefine((signals, ctx) => {
      const seenIds = new Set<string>();
      signals.forEach((signal, index) => {
        if (signal.timestamp > now) {
          ctx.addIssue({
            code: "custom",
            path: [index, "timestamp"],
            message: `timestamp ${signal.timestamp} is in the future (now is ${now})`,
          });
        }
        if (seenIds.has(signal.id)) {
          ctx.addIssue({
            code: "custom",
            path: [index, "id"],
            message: `duplicate signal id "${signal.id}"`,
          });
        }
        seenIds.add(signal.id);
      });
    });

  const result = schema.safeParse(input);
  if (!result.success) {
    throw new ProtocolRiskSignalValidationError(result.error);
  }
  return result.data;
}

export interface ProtocolRiskSignalFilter {
  readonly protocolId?: string | undefined;
  /** Start of the time window, inclusive. Unbounded when omitted. */
  readonly from?: SimulationTimestamp | undefined;
  /** End of the time window, inclusive. Unbounded when omitted. */
  readonly to?: SimulationTimestamp | undefined;
}

/**
 * Signals matching every given criterion, in input order.
 *
 * @throws RangeError when the window is inverted or a bound is NaN.
 */
export function filterProtocolRiskSignals(
  signals: readonly ProtocolRiskSignal[],
  { protocolId, from = -Infinity, to = Infinity }: ProtocolRiskSignalFilter
): ProtocolRiskSignal[] {
  if (!(from <= to)) {
    throw new RangeError(`invalid time window: from ${from} to ${to}`);
  }
  return signals.filter(
    (signal) =>
      (protocolId === undefined || signal.protocolId === protocolId) &&
      signal.timestamp >= from &&
      signal.timestamp <= to
  );
}
