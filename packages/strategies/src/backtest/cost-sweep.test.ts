import { describe, expect, it } from "vitest";
import { executeScenario } from "../execute-scenario";
import type { HistoricalRow } from "../historical-loader";
import { scenarioClock } from "../regime-scenarios";
import { BUY_AND_HOLD_ID, STRATEGY_VERSION_1 } from "../registry";
import { computeReportRiskMetrics } from "../report-builder";
import { parseScenario } from "../scenario";
import type { Scenario } from "../scenario";
import { FixedBpsSlippageModel } from "../slippage-model";
import { FixedPointDecimal } from "../types";
import {
  InvalidSweepGridError,
  MAX_SWEEP_POINTS,
  runCostSweep,
} from "./cost-sweep";

const BASE_SCENARIO_INPUT = {
  schemaVersion: 2 as const,
  window: {
    start: "2024-01-01T00:00:00Z",
    end: "2024-01-01T04:00:00Z",
    step: "PT1H",
  },
  assets: ["USDC"],
  source: {
    price: "horizon" as const,
    rate: "blend" as const,
  },
  costs: {
    swapFeeRate: "0.003",
    networkFee: "0.01",
  },
  startingCapital: "10000",
  strategy: {
    id: BUY_AND_HOLD_ID,
    version: STRATEGY_VERSION_1,
    params: { asset: "USDC" },
  },
  seed: "cost-sweep-seed",
};

function buildHistoricalRows(
  scenario: Scenario,
  prices: readonly string[]
): HistoricalRow[] {
  const clock = scenarioClock(scenario);
  const rows: HistoricalRow[] = [];
  for (const asset of scenario.assets) {
    for (let i = 0; i <= clock.stepCount; i += 1) {
      rows.push({
        asset,
        timestamp: clock.timestampAt(i),
        price: prices[i] ?? prices[prices.length - 1] ?? "1.0000",
        kind: "price",
      });
    }
  }
  for (let i = 0; i <= clock.stepCount; i += 1) {
    rows.push({
      asset: scenario.source.rate,
      timestamp: clock.timestampAt(i),
      rate: "0",
      kind: "rate",
    });
  }
  return rows;
}

function serializeSweep(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (typeof v === "bigint") {
      return `${v.toString()}n`;
    }
    if (v instanceof FixedPointDecimal) {
      return v.toString();
    }
    return v;
  });
}

describe("runCostSweep", () => {
  it("runs a one-point grid and matches executeScenario metrics and scenario networkFee", async () => {
    const scenario = parseScenario(BASE_SCENARIO_INPUT);
    const historicalData = buildHistoricalRows(scenario, [
      "1.0000",
      "1.0200",
      "0.9900",
      "1.0300",
      "1.0500",
    ]);
    const options = { historicalData, defiLlamaPools: [] as const };

    const fee = FixedPointDecimal.fromString("0.005");
    const bps = 10n;

    const sweep = await runCostSweep(scenario, [fee], [bps], options);

    expect(sweep.points).toHaveLength(1);
    expect(sweep.breakEvenBySlippage).toEqual([
      { slippageBps: bps, breakEvenFeeRate: null },
    ]);

    const directPoint = await executeScenario(scenario, {
      ...options,
      execution: {
        costSchedule: {
          swapFeeRate: fee,
          networkFee: FixedPointDecimal.fromString("0.01"),
        },
        slippageModel: new FixedBpsSlippageModel(bps),
      },
    });
    expect(directPoint.ok).toBe(true);
    if (!directPoint.ok) return;

    const point = sweep.points[0];
    expect(point).toBeDefined();
    if (!point) return;
    expect(point.swapFeeRate.toStroops()).toBe(fee.toStroops());
    expect(point.slippageBps).toBe(bps);
    expect(point.finalValue.toStroops()).toBe(
      directPoint.value.result.finalValue.toStroops()
    );
    expect(point.maxDrawdown.toStroops()).toBe(
      computeReportRiskMetrics(
        directPoint.value.result.snapshots
      ).maxDrawdown.toStroops()
    );
    expect(sweep.baseline.finalValue.toStroops()).toBeGreaterThan(
      point.finalValue.toStroops()
    );
    expect(sweep.baseline.totalReturn.toStroops()).toBeGreaterThan(0n);
  });

  it("orders points with fee outer and slippage inner and computes lowest break-even per slippage", async () => {
    const scenario = parseScenario(BASE_SCENARIO_INPUT);
    const historicalData = buildHistoricalRows(scenario, [
      "1.0000",
      "1.0100",
      "1.0200",
      "1.0300",
      "1.0400",
    ]);
    const options = { historicalData, defiLlamaPools: [] as const };

    // Deliberately pass fees out of order to verify break-even picks the lowest fee rate.
    const fees = [
      FixedPointDecimal.fromString("0.05"),
      FixedPointDecimal.fromString("0.001"),
      FixedPointDecimal.fromString("0.025"),
    ];
    const slippages = [0n, 100n];

    const sweep = await runCostSweep(scenario, fees, slippages, options);

    expect(sweep.points).toHaveLength(6);
    expect(
      sweep.points.map((p) => [p.swapFeeRate.toString(), p.slippageBps])
    ).toEqual([
      ["0.05", 0n],
      ["0.05", 100n],
      ["0.001", 0n],
      ["0.001", 100n],
      ["0.025", 0n],
      ["0.025", 100n],
    ]);

    // At 0 bps: +4% gross gain; 0.025 fee (~5% round-trip) turns return negative.
    // At 100 bps: +4% gross gain; 0.025 fee also turns return negative.
    expect(
      sweep.breakEvenBySlippage.map((b) => ({
        slippageBps: b.slippageBps,
        breakEvenFeeRate: b.breakEvenFeeRate?.toString() ?? null,
      }))
    ).toEqual([
      { slippageBps: 0n, breakEvenFeeRate: "0.025" },
      { slippageBps: 100n, breakEvenFeeRate: "0.025" },
    ]);
  });

  it("returns null break-even when all grid points remain profitable", async () => {
    const scenario = parseScenario(BASE_SCENARIO_INPUT);
    const historicalData = buildHistoricalRows(scenario, [
      "1.0000",
      "1.0500",
      "1.1000",
      "1.1500",
      "1.2000",
    ]);
    const options = { historicalData, defiLlamaPools: [] as const };

    const fees = [
      FixedPointDecimal.fromString("0"),
      FixedPointDecimal.fromString("0.001"),
    ];
    const slippages = [0n, 5n];

    const sweep = await runCostSweep(scenario, fees, slippages, options);

    for (const point of sweep.points) {
      expect(point.totalReturn.toStroops()).toBeGreaterThan(0n);
    }
    expect(sweep.breakEvenBySlippage).toEqual([
      { slippageBps: 0n, breakEvenFeeRate: null },
      { slippageBps: 5n, breakEvenFeeRate: null },
    ]);
  });

  it("is deterministic: two sweeps over the same inputs serialize byte-identically", async () => {
    const scenario = parseScenario(BASE_SCENARIO_INPUT);
    const historicalData = buildHistoricalRows(scenario, [
      "1.0000",
      "1.0200",
      "1.0100",
      "1.0300",
      "1.0400",
    ]);
    const options = { historicalData, defiLlamaPools: [] as const };
    const fees = [
      FixedPointDecimal.fromString("0.001"),
      FixedPointDecimal.fromString("0.01"),
    ];
    const slippages = [0n, 10n];

    const first = await runCostSweep(scenario, fees, slippages, options);
    const second = await runCostSweep(scenario, fees, slippages, options);

    expect(serializeSweep(first)).toBe(serializeSweep(second));
  });

  it("throws InvalidSweepGridError for empty, negative, or duplicate inputs", async () => {
    const scenario = parseScenario(BASE_SCENARIO_INPUT);
    const validFee = [FixedPointDecimal.fromString("0.001")];
    const validSlippage = [5n];

    await expect(
      runCostSweep(scenario, [], validSlippage)
    ).rejects.toBeInstanceOf(InvalidSweepGridError);

    await expect(runCostSweep(scenario, validFee, [])).rejects.toBeInstanceOf(
      InvalidSweepGridError
    );

    await expect(
      runCostSweep(
        scenario,
        [FixedPointDecimal.fromString("-0.001")],
        validSlippage
      )
    ).rejects.toBeInstanceOf(InvalidSweepGridError);

    await expect(
      runCostSweep(scenario, validFee, [-1n])
    ).rejects.toBeInstanceOf(InvalidSweepGridError);

    await expect(
      runCostSweep(
        scenario,
        [
          FixedPointDecimal.fromString("0.001"),
          FixedPointDecimal.fromString("0.0010"),
        ],
        validSlippage
      )
    ).rejects.toBeInstanceOf(InvalidSweepGridError);

    await expect(
      runCostSweep(scenario, validFee, [5n, 5n])
    ).rejects.toBeInstanceOf(InvalidSweepGridError);
  });

  it("allows 400 grid points and rejects 401 with InvalidSweepGridError", async () => {
    const scenario = parseScenario(BASE_SCENARIO_INPUT);
    const historicalData = buildHistoricalRows(scenario, [
      "1.0000",
      "1.0100",
      "1.0200",
      "1.0300",
      "1.0400",
    ]);
    const options = { historicalData, defiLlamaPools: [] as const };

    expect(MAX_SWEEP_POINTS).toBe(400);

    const fees20 = Array.from({ length: 20 }, (_, i) =>
      FixedPointDecimal.fromStroops(BigInt(i) * 1000n)
    );
    const slippages20 = Array.from({ length: 20 }, (_, i) => BigInt(i));

    const sweep400 = await runCostSweep(scenario, fees20, slippages20, options);
    expect(sweep400.points).toHaveLength(400);

    const fees401 = Array.from({ length: 401 }, (_, i) =>
      FixedPointDecimal.fromStroops(BigInt(i) * 1000n)
    );
    await expect(
      runCostSweep(scenario, fees401, [0n], options)
    ).rejects.toBeInstanceOf(InvalidSweepGridError);
  });
});
