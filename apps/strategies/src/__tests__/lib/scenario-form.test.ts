import { describe, expect, it } from "vitest";
import {
  DEFAULT_CASH_RATE_ANNUAL,
  defaultFormValues,
  fromScenario,
  hasParamFields,
  parseAssetList,
  parseParamLines,
  presetValues,
  registeredStrategyIds,
  registeredVersion,
  toScenarioInput,
  toSyntheticMarket,
} from "../../lib/scenario-form";
import { buildRegimeScenario } from "@meridian/strategies";
import type { ScenarioRun } from "../../lib/scenario-run";
import type { BacktestResult } from "@meridian/strategies";
import { createRunRecord } from "../../lib/run-history";

function makeDecimal(value: string): BacktestResult["initialCash"] {
  return { toString: () => value } as BacktestResult["initialCash"];
}

describe("scenario form helpers", () => {
  it("falls back to an empty params object for an unknown strategy", () => {
    const values = presetValues("trending", "not-a-strategy");

    expect(values.params).toEqual({});
    expect(values.strategyVersion).toBe("");
    expect(hasParamFields("not-a-strategy")).toBe(false);
  });

  it("keeps the default cash rate for a preset", () => {
    expect(presetValues("ranging").cashRateAnnual).toBe(
      DEFAULT_CASH_RATE_ANNUAL
    );
    expect(defaultFormValues().cashRateAnnual).toBe(DEFAULT_CASH_RATE_ANNUAL);
  });

  it("lists registered strategies without duplicate ids", () => {
    const ids = registeredStrategyIds();

    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
    expect(registeredVersion("not-a-strategy")).toBeUndefined();
  });

  it("parses free-form param lines with and without a separator", () => {
    expect(parseParamLines("asset=USDC\nflag\nkey = value\n\n")).toEqual({
      asset: "USDC",
      flag: "",
      key: "value",
    });
  });

  it("builds a scenario input from param fields or free-form text", () => {
    const withFields = presetValues("trending", "buy-and-hold");
    expect(toScenarioInput(withFields)).toMatchObject({
      strategy: {
        params: { asset: withFields.params.asset?.trim() },
      },
    });

    const freeForm = {
      ...presetValues("trending", "not-a-strategy"),
      paramsText: "asset = USDC",
    };
    expect(toScenarioInput(freeForm)).toMatchObject({
      strategy: { params: { asset: "USDC" } },
    });
  });

  it("splits asset lists and drops empty entries", () => {
    expect(parseAssetList("USDC, EURC ,, ")).toEqual(["USDC", "EURC"]);
  });

  it("builds a synthetic market from the form values", () => {
    const market = toSyntheticMarket({
      ...presetValues("trending"),
      cashRateAnnual: "0.07",
    });

    expect(market.regime).toBe("trending");
    expect(market.cashRateAnnual).toBe("0.07");
  });

  describe("fromScenario round trip", () => {
    function makeRun(): ScenarioRun {
      const scenario = buildRegimeScenario("trending");
      return {
        scenario,
        market: {
          regime: "trending",
          startPrice: "1",
          drift: "0",
          volatility: "0",
          cashRateAnnual: "0.05",
        },
        result: {
          strategyName: "buy-and-hold",
          initialCash: makeDecimal("10000"),
          snapshots: [],
          finalValue: makeDecimal("11000"),
          strategyEquity: makeDecimal("11000"),
          totalInterest: makeDecimal("1000"),
          totalFunding: makeDecimal("0"),
          totalFees: makeDecimal("0"),
        },
      };
    }

    it("converts a buy-and-hold run back to form values", () => {
      const run = makeRun();
      const record = createRunRecord(run);
      const formValues = fromScenario(record.scenario, record.market);

      expect(formValues.regime).toBe("trending");
      expect(formValues.strategyId).toBe("buy-and-hold");
      expect(formValues.strategyVersion).toBe("1.0.0");
      expect(formValues.params).toEqual({ asset: "USDC" });
      expect(formValues.paramsText).toBe("");
      expect(formValues.cashRateAnnual).toBe("0.05");
    });

    it("converts a delta-neutral run back to form values", () => {
      const scenario = buildRegimeScenario("ranging");
      const run: ScenarioRun = {
        scenario: {
          ...scenario,
          strategy: { id: "delta-neutral", version: "1.0.0", params: {} },
        },
        market: {
          regime: "ranging",
          startPrice: "1",
          drift: "0",
          volatility: "0",
          cashRateAnnual: "0.07",
        },
        result: {
          strategyName: "delta-neutral",
          initialCash: makeDecimal("10000"),
          snapshots: [],
          finalValue: makeDecimal("11000"),
          strategyEquity: makeDecimal("11000"),
          totalInterest: makeDecimal("1000"),
          totalFunding: makeDecimal("0"),
          totalFees: makeDecimal("0"),
        },
      };
      const record = createRunRecord(run);
      const formValues = fromScenario(record.scenario, record.market);

      expect(formValues.regime).toBe("ranging");
      expect(formValues.strategyId).toBe("delta-neutral");
      expect(formValues.strategyVersion).toBe("1.0.0");
      expect(formValues.params.asset).toBe("USDC");
      expect(formValues.params.targetLeverage).toBeDefined();
      expect(formValues.params.rebalanceBandBps).toBeDefined();
      expect(formValues.params.fundingRatePerSecond).toBeDefined();
      expect(formValues.paramsText).toBe("");
      expect(formValues.cashRateAnnual).toBe("0.07");
    });

    it("round trips form values through toScenarioInput and fromScenario", () => {
      const original = presetValues("trending", "buy-and-hold");
      const run = makeRun();
      const record = createRunRecord(run);
      const formValues = fromScenario(record.scenario, record.market);

      const input = toScenarioInput(formValues);
      expect(input).toMatchObject({
        window: {
          start: original.windowStart.trim(),
          end: original.windowEnd.trim(),
          step: original.windowStep.trim(),
        },
        assets: original.assets.split(",").map((a) => a.trim()),
        source: { price: original.priceSource, rate: original.rateSource },
        startingCapital: original.startingCapital.trim(),
        strategy: {
          id: original.strategyId.trim(),
          version: original.strategyVersion.trim(),
          params: { asset: original.params.asset?.trim() },
        },
        seed: original.seed,
      });
    });
  });
});
