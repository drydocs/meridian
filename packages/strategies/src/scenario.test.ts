import { describe, it, expect } from "vitest";
import {
  SCENARIO_SCHEMA_VERSION,
  SCENARIO_DECIMAL_PLACES,
  PRICE_SOURCES,
  RATE_SOURCES,
  ScenarioSchema,
  ScenarioValidationError,
  formatScenarioError,
  parseScenario,
  safeParseScenario,
  scenarioCostSchedule,
} from "./scenario";
import type { Scenario } from "./scenario";
import { ZERO_COSTS } from "./costs";
import { ComposedStrategy } from "./composition";
import {
  StrategyParamsError,
  UnknownStrategyError,
  resolveComposition,
} from "./registry";

/**
 * Minimal valid scenario, deliberately omitting `schemaVersion` and
 * `strategy.params` so the default-application tests below can exercise them.
 */
const VALID_INPUT = {
  window: {
    start: "2024-01-01T00:00:00Z",
    end: "2024-02-01T00:00:00Z",
    step: "PT1H",
  },
  assets: ["USDC", "EURC"],
  source: { price: "horizon", rate: "blend" },
  costs: { swapFeeRate: "0", networkFee: "0" },
  startingCapital: "10000",
  strategy: {
    id: "blend-loop",
    version: "1.0.0",
    params: { targetUtilization: "0.85" },
  },
  seed: "scenario-874",
} as const;

/** Returns the flattened, field-qualified error message for a failing input. */
function failureTextFor(input: unknown): string {
  const result = ScenarioSchema.safeParse(input);
  expect(result.success).toBe(false);
  if (result.success) throw new Error("expected parse to fail");
  return formatScenarioError(result.error);
}

describe("ScenarioSchema", () => {
  it("parses a valid scenario into the expected typed object", () => {
    const scenario: Scenario = parseScenario(VALID_INPUT);

    expect(scenario).toEqual({
      schemaVersion: SCENARIO_SCHEMA_VERSION,
      window: {
        start: "2024-01-01T00:00:00Z",
        end: "2024-02-01T00:00:00Z",
        step: "PT1H",
      },
      assets: ["USDC", "EURC"],
      source: { price: "horizon", rate: "blend" },
      costs: { swapFeeRate: "0", networkFee: "0" },
      startingCapital: "10000",
      strategy: {
        id: "blend-loop",
        version: "1.0.0",
        params: { targetUtilization: "0.85" },
      },
      seed: "scenario-874",
    });
    expect(scenario.schemaVersion).toBe(SCENARIO_SCHEMA_VERSION);
  });

  it("defaults schemaVersion and strategy.params when omitted", () => {
    const scenario = parseScenario({
      ...VALID_INPUT,
      strategy: { id: "blend-loop", version: "1.0.0" },
    });

    expect(scenario.schemaVersion).toBe(SCENARIO_SCHEMA_VERSION);
    expect(scenario.strategy?.params).toEqual({});
  });

  it("defaults missing costs to zero and accepts version 1 scenarios", () => {
    // VALID_INPUT declares explicit zero costs, so drop the field to prove the
    // default applies to a scenario that omits it.
    const withoutCosts: Record<string, unknown> = { ...VALID_INPUT };
    delete withoutCosts.costs;
    const omitted = parseScenario(withoutCosts);
    expect(omitted.costs).toEqual({ swapFeeRate: "0", networkFee: "0" });
    expect(scenarioCostSchedule(omitted)).toEqual(ZERO_COSTS);

    const versionOne = parseScenario({ ...withoutCosts, schemaVersion: 1 });
    expect(versionOne.schemaVersion).toBe(1);
    expect(scenarioCostSchedule(versionOne)).toEqual(ZERO_COSTS);

    const versionOneExplicit = parseScenario({
      ...VALID_INPUT,
      schemaVersion: 1,
    });
    expect(scenarioCostSchedule(versionOneExplicit)).toEqual(ZERO_COSTS);
  });

  it("parses scenario costs as the existing fixed-point CostSchedule", () => {
    const scenario = parseScenario({
      ...VALID_INPUT,
      costs: { swapFeeRate: "0.003", networkFee: "0.0000100" },
    });

    expect(scenarioCostSchedule(scenario).swapFeeRate.toString()).toBe("0.003");
    expect(scenarioCostSchedule(scenario).networkFee.toString()).toBe(
      "0.00001"
    );
  });

  it("rejects invalid costs with field-qualified errors", () => {
    const invalidSchedules = [
      { swapFeeRate: 0.003, networkFee: "0" },
      { swapFeeRate: "-0.1", networkFee: "0" },
      { swapFeeRate: "0.00000001", networkFee: "0" },
      { swapFeeRate: "0", networkFee: "-1" },
      { swapFeeRate: "0", networkFee: "0", unexpected: "0" },
    ];

    for (const costs of invalidSchedules) {
      expect(failureTextFor({ ...VALID_INPUT, costs })).toContain("costs");
    }
    expect(SCENARIO_DECIMAL_PLACES).toBe(7);
  });

  it("accepts every declared price and rate source", () => {
    for (const price of PRICE_SOURCES) {
      for (const rate of RATE_SOURCES) {
        const result = ScenarioSchema.safeParse({
          ...VALID_INPUT,
          source: { price, rate },
        });
        expect(result.success).toBe(true);
      }
    }
  });

  it("accepts an optional hedge source from PRICE_SOURCES and rejects unknown values", () => {
    for (const hedge of PRICE_SOURCES) {
      const scenario = parseScenario({
        ...VALID_INPUT,
        source: { price: "horizon", hedge, rate: "blend" },
      });
      expect(scenario.source.hedge).toBe(hedge);
    }

    const message = failureTextFor({
      ...VALID_INPUT,
      source: { price: "horizon", hedge: "unknown", rate: "blend" },
    });
    expect(message).toContain("source.hedge");
  });

  it("is deterministic: the same input always yields the same scenario", () => {
    expect(parseScenario(VALID_INPUT)).toEqual(parseScenario(VALID_INPUT));
  });

  it("accepts a fixed-point value with the full 7 fractional digits", () => {
    const scenario = parseScenario({
      ...VALID_INPUT,
      startingCapital: "1.1234567",
    });
    expect(scenario.startingCapital).toBe("1.1234567");
  });

  it("rejects a fixed-point value with more than 7 fractional digits", () => {
    const message = failureTextFor({
      ...VALID_INPUT,
      startingCapital: "1.12345678",
    });
    expect(message).toContain("startingCapital");
    expect(message).toContain("7 decimal places");
  });
});

describe("ScenarioSchema monetary fields reject floats", () => {
  it("rejects a number for startingCapital (no floats)", () => {
    const message = failureTextFor({ ...VALID_INPUT, startingCapital: 10000 });
    expect(message).toContain("startingCapital");
  });

  it("rejects a fractional number for startingCapital (no floats)", () => {
    const message = failureTextFor({
      ...VALID_INPUT,
      startingCapital: 10000.5,
    });
    expect(message).toContain("startingCapital");
  });

  it("rejects a negative startingCapital with a specific message", () => {
    const message = failureTextFor({ ...VALID_INPUT, startingCapital: "-100" });
    expect(message).toContain("startingCapital");
    expect(message).toContain("non-negative");
  });

  it("rejects a zero startingCapital", () => {
    const message = failureTextFor({ ...VALID_INPUT, startingCapital: "0" });
    expect(message).toContain("startingCapital must be greater than zero");
  });

  it("rejects a zero startingCapital written with leading zeros", () => {
    for (const startingCapital of ["00", "000", "00.0", "0.0000000"]) {
      const message = failureTextFor({ ...VALID_INPUT, startingCapital });
      expect(message).toContain("startingCapital must be greater than zero");
    }
  });

  it("rejects a number-valued strategy param (no floats in config)", () => {
    const message = failureTextFor({
      ...VALID_INPUT,
      strategy: { id: "s", version: "1.0.0", params: { rate: 0.05 } },
    });
    expect(message).toContain("strategy.params.rate");
  });
});

describe("ScenarioSchema window validation", () => {
  it("rejects a window whose end is not after its start", () => {
    const message = failureTextFor({
      ...VALID_INPUT,
      window: {
        start: "2024-02-01T00:00:00Z",
        end: "2024-01-01T00:00:00Z",
        step: "PT1H",
      },
    });
    expect(message).toContain("window.end must be after window.start");
  });

  it("rejects a window whose end equals its start", () => {
    const message = failureTextFor({
      ...VALID_INPUT,
      window: {
        start: "2024-01-01T00:00:00Z",
        end: "2024-01-01T00:00:00Z",
        step: "PT1H",
      },
    });
    expect(message).toContain("window.end must be after window.start");
  });

  it("rejects a non-ISO start instant naming window.start", () => {
    const message = failureTextFor({
      ...VALID_INPUT,
      window: { ...VALID_INPUT.window, start: "2024-01-01" },
    });
    expect(message).toContain("window.start");
    expect(message).toContain("ISO-8601");
  });

  it("rejects a non-duration step naming window.step", () => {
    const message = failureTextFor({
      ...VALID_INPUT,
      window: { ...VALID_INPUT.window, step: "1h" },
    });
    expect(message).toContain("window.step");
  });

  it("rejects an impossible calendar date that Date.parse would roll over", () => {
    for (const start of [
      "2024-02-31T00:00:00Z",
      "2023-02-29T00:00:00Z",
      "2024-11-31T00:00:00Z",
    ]) {
      const message = failureTextFor({
        ...VALID_INPUT,
        window: { ...VALID_INPUT.window, start },
      });
      expect(message).toContain("window.start must be a real calendar instant");
    }
  });

  it("rejects an out-of-range clock time instead of throwing", () => {
    for (const start of ["2024-01-01T25:00:00Z", "2024-13-01T00:00:00Z"]) {
      const message = failureTextFor({
        ...VALID_INPUT,
        window: { ...VALID_INPUT.window, start },
      });
      expect(message).toContain("window.start must be a real calendar instant");
    }
  });

  it("accepts a real leap day", () => {
    const result = ScenarioSchema.safeParse({
      ...VALID_INPUT,
      window: {
        start: "2024-02-29T00:00:00Z",
        end: "2024-03-01T00:00:00Z",
        step: "PT1H",
      },
    });
    expect(result.success).toBe(true);
  });

  it("rejects a zero-length step duration", () => {
    for (const step of ["P", "P0D", "P0W", "PT0S", "PT0M"]) {
      const message = failureTextFor({
        ...VALID_INPUT,
        window: { ...VALID_INPUT.window, step },
      });
      expect(message).toContain("window.step must be a positive duration");
    }
  });

  it("rejects a step duration with a dangling time marker", () => {
    const message = failureTextFor({
      ...VALID_INPUT,
      window: { ...VALID_INPUT.window, step: "P1DT" },
    });
    expect(message).toContain("window.step must be an ISO-8601 duration");
  });

  it("accepts a positive step that carries a zero component", () => {
    const result = ScenarioSchema.safeParse({
      ...VALID_INPUT,
      window: { ...VALID_INPUT.window, step: "P1DT0H" },
    });
    expect(result.success).toBe(true);
  });
});

describe("ScenarioSchema asset list validation", () => {
  it("rejects an empty asset list", () => {
    const message = failureTextFor({ ...VALID_INPUT, assets: [] });
    expect(message).toContain("assets must contain at least one asset symbol");
  });

  it("rejects duplicate asset symbols", () => {
    const message = failureTextFor({
      ...VALID_INPUT,
      assets: ["USDC", "USDC"],
    });
    expect(message).toContain("duplicate");
  });

  it("rejects a malformed asset symbol naming the index", () => {
    const message = failureTextFor({ ...VALID_INPUT, assets: ["usdc"] });
    expect(message).toContain("assets.0");
    expect(message).toContain("uppercase asset symbol");
  });
});

describe("ScenarioSchema source validation", () => {
  it("rejects an unknown price source naming source.price", () => {
    const message = failureTextFor({
      ...VALID_INPUT,
      source: { price: "oracle", rate: "blend" },
    });
    expect(message).toContain(
      "source.price must be one of: horizon, defillama"
    );
  });

  it("rejects an unknown rate source naming source.rate", () => {
    const message = failureTextFor({
      ...VALID_INPUT,
      source: { price: "horizon", rate: "defillama" },
    });
    expect(message).toContain("source.rate must be one of: blend, defindex");
  });
});

describe("ScenarioSchema strictness and required fields", () => {
  it("rejects an unknown top-level key instead of dropping it", () => {
    const message = failureTextFor({ ...VALID_INPUT, notAField: 1 });
    expect(message).toContain("notAField");
  });

  it("rejects an unknown key inside a nested block", () => {
    const message = failureTextFor({
      ...VALID_INPUT,
      window: { ...VALID_INPUT.window, extraWindowKey: true },
    });
    expect(message).toContain("extraWindowKey");
  });

  it("reports every missing required field", () => {
    const message = failureTextFor({});
    for (const field of [
      "window",
      "assets",
      "source",
      "startingCapital",
      "seed",
    ]) {
      expect(message).toContain(field);
    }
  });
});

describe("parseScenario", () => {
  it("returns a fully typed scenario for valid input", () => {
    const scenario = parseScenario(VALID_INPUT);
    expect(scenario.assets).toEqual(["USDC", "EURC"]);
    expect(scenario.source.rate).toBe("blend");
  });

  it("throws a ScenarioValidationError naming the offending field", () => {
    expect(() =>
      parseScenario({ ...VALID_INPUT, startingCapital: "-1" })
    ).toThrow(ScenarioValidationError);

    try {
      parseScenario({ ...VALID_INPUT, startingCapital: "-1" });
      throw new Error("expected parseScenario to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ScenarioValidationError);
      const validationError = error as ScenarioValidationError;
      expect(validationError.message).toContain("startingCapital");
      expect(validationError.issues.length).toBeGreaterThan(0);
    }
  });
});

describe("safeParseScenario", () => {
  it("returns the parsed data on success", () => {
    const result = safeParseScenario(VALID_INPUT);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.seed).toBe("scenario-874");
    }
  });

  it("returns a ScenarioValidationError instead of throwing", () => {
    const result = safeParseScenario({});
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(ScenarioValidationError);
      expect(result.error.message).toContain("window");
    }
  });
});

describe("formatScenarioError", () => {
  it("dot-joins the field path into the message", () => {
    const result = ScenarioSchema.safeParse({
      ...VALID_INPUT,
      source: { price: "horizon", rate: "nope" },
    });
    expect(result.success).toBe(false);
    if (result.success) throw new Error("expected parse to fail");
    expect(formatScenarioError(result.error)).toBe(
      "source.rate: source.rate must be one of: blend, defindex"
    );
  });

  it("labels an object-level issue with (root)", () => {
    const result = ScenarioSchema.safeParse({ ...VALID_INPUT, extra: true });
    expect(result.success).toBe(false);
    if (result.success) throw new Error("expected parse to fail");
    expect(formatScenarioError(result.error)).toContain("(root)");
  });
});

describe("Scenario composition (v3)", () => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { strategy: _unusedStrategy, ...BASE_WITHOUT_STRATEGY } = VALID_INPUT;

  const COMPOSED_INPUT = {
    ...BASE_WITHOUT_STRATEGY,
    schemaVersion: 3,
    assets: ["USDC", "EURC"],
    composition: {
      members: [
        {
          id: "usdc-core",
          strategy: {
            id: "buy-and-hold",
            version: "1.0.0",
            params: { asset: "USDC" },
          },
          allocation: "0.6",
        },
        {
          id: "eurc-core",
          strategy: {
            id: "buy-and-hold",
            version: "1.0.0",
            params: { asset: "EURC" },
          },
          allocation: "0.4",
        },
      ],
    },
  };

  it("still parses version 1 and version 2 scenarios", () => {
    const v1 = parseScenario({ ...VALID_INPUT, schemaVersion: 1 });
    const v2 = parseScenario({ ...VALID_INPUT, schemaVersion: 2 });
    expect(v1.schemaVersion).toBe(1);
    expect(v2.schemaVersion).toBe(2);
  });

  it("parses a version 3 composed scenario with optional constraints and drift", () => {
    const parsed = parseScenario({
      ...COMPOSED_INPUT,
      composition: {
        ...COMPOSED_INPUT.composition,
        constraints: {
          mode: "clamp",
          maxMemberWeight: "0.8",
          maxAggregateExposure: "0.9",
          maxMemberCount: 4,
          minCashBuffer: "0.05",
        },
        drift: {
          threshold: "0.05",
          calendarIntervalMs: 86_400_000,
        },
      },
    });
    expect(parsed.schemaVersion).toBe(3);
    expect(parsed.composition?.members).toHaveLength(2);
    expect(parsed.composition?.constraints?.mode).toBe("clamp");
    expect(parsed.composition?.drift?.threshold).toBe("0.05");
  });

  it("rejects allocations that do not sum to 1", () => {
    const message = failureTextFor({
      ...COMPOSED_INPUT,
      composition: {
        members: [
          { ...COMPOSED_INPUT.composition.members[0]!, allocation: "0.5" },
          { ...COMPOSED_INPUT.composition.members[1]!, allocation: "0.3" },
        ],
      },
    });
    expect(message).toContain("composition.members");
    expect(message).toContain("sum to 1");
  });

  it("rejects duplicate member ids", () => {
    const message = failureTextFor({
      ...COMPOSED_INPUT,
      composition: {
        members: [
          { ...COMPOSED_INPUT.composition.members[0]!, id: "dup" },
          { ...COMPOSED_INPUT.composition.members[1]!, id: "dup" },
        ],
      },
    });
    expect(message).toContain("duplicate member id");
  });

  it("rejects member ids containing /", () => {
    const message = failureTextFor({
      ...COMPOSED_INPUT,
      composition: {
        members: [
          { ...COMPOSED_INPUT.composition.members[0]!, id: "core/usdc" },
          COMPOSED_INPUT.composition.members[1]!,
        ],
      },
    });
    expect(message).toContain('must not contain "/"');
  });

  it("rejects a scenario declaring both strategy and composition", () => {
    const message = failureTextFor({
      ...VALID_INPUT,
      composition: COMPOSED_INPUT.composition,
    });
    expect(message).toContain("cannot declare both strategy and composition");
  });

  it("rejects a scenario declaring neither strategy nor composition", () => {
    const message = failureTextFor(BASE_WITHOUT_STRATEGY);
    expect(message).toContain("must declare either strategy or composition");
  });

  it("rejects a drift block with neither threshold nor calendarIntervalMs", () => {
    const message = failureTextFor({
      ...COMPOSED_INPUT,
      composition: { ...COMPOSED_INPUT.composition, drift: {} },
    });
    expect(message).toContain(
      "requires at least one of threshold or calendarIntervalMs"
    );
  });

  it("resolves a composition with every constraint and drift field set", () => {
    const scenario = parseScenario({
      ...COMPOSED_INPUT,
      composition: {
        ...COMPOSED_INPUT.composition,
        constraints: {
          mode: "reject",
          maxMemberWeight: "0.8",
          maxAggregateExposure: "0.9",
          maxMemberCount: 4,
          minCashBuffer: "0.05",
        },
        drift: { threshold: "0.05", calendarIntervalMs: 86_400_000 },
      },
    });
    const composed = resolveComposition(scenario);
    expect(composed).toBeInstanceOf(ComposedStrategy);
    expect(
      composed.memberAllocations.map((member) => member.allocation.toString())
    ).toEqual(["0.6", "0.4"]);
  });

  it("resolves a composition with only some constraint and drift fields set", () => {
    const withoutMaxWeight = parseScenario({
      ...COMPOSED_INPUT,
      composition: {
        ...COMPOSED_INPUT.composition,
        constraints: {
          maxAggregateExposure: "0.9",
          minCashBuffer: "0.05",
        },
        drift: { calendarIntervalMs: 86_400_000 },
      },
    });
    const withoutCalendar = parseScenario({
      ...COMPOSED_INPUT,
      composition: {
        ...COMPOSED_INPUT.composition,
        constraints: { mode: "clamp", maxMemberCount: 2 },
        drift: { threshold: "0.1" },
      },
    });
    expect(resolveComposition(withoutMaxWeight)).toBeInstanceOf(
      ComposedStrategy
    );
    expect(resolveComposition(withoutCalendar)).toBeInstanceOf(
      ComposedStrategy
    );
  });

  it("rejects resolving a scenario that has no composition block", () => {
    const scenario = parseScenario(VALID_INPUT);
    expect(() => resolveComposition(scenario)).toThrow(TypeError);
  });

  it("prefixes an unknown member strategy error with the member path", () => {
    const scenario = parseScenario({
      ...COMPOSED_INPUT,
      composition: {
        members: [
          {
            ...COMPOSED_INPUT.composition.members[0]!,
            strategy: { id: "no-such", version: "1.0.0", params: {} },
          },
          COMPOSED_INPUT.composition.members[1]!,
        ],
      },
    });
    let caught: unknown;
    try {
      resolveComposition(scenario);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(UnknownStrategyError);
    expect((caught as Error).message).toContain(
      "composition.members.usdc-core"
    );
  });

  it("rewrites an invalid member param to a member-qualified field path", () => {
    const scenario = parseScenario({
      ...COMPOSED_INPUT,
      composition: {
        members: [
          {
            ...COMPOSED_INPUT.composition.members[0]!,
            strategy: {
              id: "buy-and-hold",
              version: "1.0.0",
              params: { asset: "XYZ" },
            },
          },
          COMPOSED_INPUT.composition.members[1]!,
        ],
      },
    });
    let caught: unknown;
    try {
      resolveComposition(scenario);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(StrategyParamsError);
    expect((caught as StrategyParamsError).param).toBe(
      "composition.members.usdc-core.asset"
    );
  });
});
