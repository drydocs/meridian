import { describe, expect, it } from "vitest";
import {
  DEFAULT_CASH_RATE_ANNUAL,
  checkAllocationSum,
  defaultFormValues,
  hasParamFields,
  parseAssetList,
  parseParamLines,
  presetValues,
  registeredStrategyIds,
  registeredVersion,
  toScenarioInput,
  toSyntheticMarket,
} from "../../lib/scenario-form";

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

  it("checks composition allocation sums and builds a composition scenario", () => {
    const base = defaultFormValues();
    expect(checkAllocationSum(base.members)).toEqual({
      sum: "1",
      valid: true,
    });
    expect(
      checkAllocationSum([
        { ...base.members[0]!, allocation: "0.4" },
        { ...base.members[1]!, allocation: "0.4" },
      ])
    ).toEqual({
      sum: "0.8",
      valid: false,
    });

    const input = toScenarioInput({ ...base, mode: "composition" });
    expect(input).toMatchObject({
      composition: {
        members: [
          { id: "member-1", allocation: "0.5" },
          { id: "member-2", allocation: "0.5" },
        ],
      },
    });
    expect(input).not.toHaveProperty("strategy");
  });
});
