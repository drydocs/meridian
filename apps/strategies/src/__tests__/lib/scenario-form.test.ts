import { describe, expect, it } from "vitest";
import {
  DEFAULT_CASH_RATE_ANNUAL,
  applyRegime,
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
    const preset = presetValues("trending");
    const market = toSyntheticMarket({
      ...preset,
      cashRateAnnual: "0.07",
      marketAssets: {
        ...preset.marketAssets,
        USDC: { startPrice: "1.0", drift: "0", volatility: "0" },
        EURC: { startPrice: "1.1", drift: "0.002", volatility: "0.05" },
      },
    });

    expect(market.regime).toBe("trending");
    expect(market.cashRateAnnual).toBe("0.07");
    expect(market.assets.USDC).toEqual({
      startPrice: "1.0",
      drift: "0",
      volatility: "0",
    });
    expect(market.assets.EURC).toEqual({
      startPrice: "1.1",
      drift: "0.002",
      volatility: "0.05",
    });
  });

  it("applies a regime preset to market model fields without resetting other edits", () => {
    const edited = {
      ...presetValues("trending"),
      assets: "USDC, EURC",
      startingCapital: "25000",
      seed: "custom-seed",
    };
    const updated = applyRegime(edited, "ranging");

    expect(updated.regime).toBe("ranging");
    expect(updated.assets).toBe("USDC, EURC");
    expect(updated.startingCapital).toBe("25000");
    expect(updated.seed).toBe("custom-seed");
    expect(updated.marketAssets.USDC).toEqual(
      presetValues("ranging").marketAssets.USDC
    );
  });
});
