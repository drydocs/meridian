import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import horizonFixture from "../../test-fixtures/history/horizon.json";
import priceFixture from "../../test-fixtures/history/defillama-prices.json";
import rateFixture from "../../test-fixtures/history/defillama-rates.json";
import { HorizonHistoryClient } from "./horizon-history";
import { DeFiLlamaHistoryClient } from "./defillama-history";
import {
  MissingSourceDataError,
  resolveScenarioSources,
} from "../scenario-sources";
import { parseScenario } from "../scenario";
import type { HistoryFetch, HistoryRequest } from "./client";

const DAY = 86_400_000;
const START = Date.parse("2026-12-02T00:00:00Z");
const request: HistoryRequest = {
  asset: "XLM",
  startMs: START,
  endMs: START + 2 * DAY,
  stepMs: DAY,
};
const rateRequest = {
  ...request,
  asset: "USDC",
  startMs: Date.parse("2026-12-13T00:00:00Z"),
  endMs: Date.parse("2026-12-16T00:00:00Z"),
};
const json = (value: unknown) =>
  new Response(JSON.stringify(value), { status: 200 });
function horizonFetch(pageSize = 200) {
  return vi.fn<HistoryFetch>(async (input) => {
    const url = new URL(String(input));
    const records = horizonFixture.response._embedded.records
      .filter(
        (p) =>
          Number(p.timestamp) >= Number(url.searchParams.get("start_time")) &&
          Number(p.timestamp) < Number(url.searchParams.get("end_time"))
      )
      .slice(0, pageSize);
    return json({ _embedded: { records } });
  });
}
function llamaFetch() {
  return vi.fn<HistoryFetch>(async (url) =>
    json(
      String(url).includes("yields.llama.fi")
        ? rateFixture.response
        : priceFixture.response
    )
  );
}
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Live network forbidden in history tests");
    })
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("Horizon history", () => {
  it("paginates recorded buckets in milliseconds, prices in USDC, and exposes closes only after the bucket", async () => {
    const fetcher = horizonFetch(2);
    const points = await new HorizonHistoryClient(fetcher).getPrices(request);
    expect(points.map((p) => p.timestampMs)).toEqual([
      START,
      START + DAY,
      START + 2 * DAY,
    ]);
    expect(points.map((p) => p.value.toString())).toEqual(
      horizonFixture.response._embedded.records.slice(0, 3).map((p) => p.close)
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
    const firstUrl = new URL(String(fetcher.mock.calls[0]![0]));
    expect(firstUrl.origin).toBe("https://horizon.stellar.org");
    expect(Object.fromEntries(firstUrl.searchParams)).toMatchObject({
      base_asset_type: "native",
      counter_asset_code: "USDC",
      resolution: String(DAY),
      start_time: String(START - DAY),
      end_time: String(request.endMs),
      limit: "200",
      order: "asc",
    });
    expect(points[0]).toMatchObject({
      source: "horizon",
      requestUrl: firstUrl.href,
      observedTimestampMs: START,
    });
    expect(points[2]!.requestUrl).toBe(String(fetcher.mock.calls[1]![0]));
  });

  it("uses testnet issuers and supports explicitly mapped long asset codes", async () => {
    const fetcher = horizonFetch();
    const assets = { TOKEN: { code: "LONGTOKEN", issuer: "G-TEST-ISSUER" } };
    const client = new HorizonHistoryClient(fetcher, {
      network: "testnet",
      assets,
    });
    assets.TOKEN.issuer = "MUTATED";
    await client.getPrices({ ...request, asset: "TOKEN" });
    const url = new URL(String(fetcher.mock.calls[0]![0]));
    expect(url.hostname).toBe("horizon-testnet.stellar.org");
    expect(url.searchParams.get("base_asset_type")).toBe("credit_alphanum12");
    expect(url.searchParams.get("base_asset_issuer")).toBe("G-TEST-ISSUER");
    expect(url.searchParams.get("counter_asset_issuer")).toBe(
      "GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56"
    );
    await client.getPrices({ ...request, asset: "EURC" });
    expect(
      new URL(String(fetcher.mock.calls[1]![0])).searchParams.get(
        "base_asset_type"
      )
    ).toBe("credit_alphanum4");
  });

  it("represents the USDC quote unit without an invalid self-pair request", async () => {
    const fetcher = horizonFetch();
    const points = await new HorizonHistoryClient(fetcher).getPrices({
      ...request,
      asset: "USDC",
    });
    expect(points.map((p) => p.value.toString())).toEqual([
      "1.0000000",
      "1.0000000",
      "1.0000000",
    ]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    { stepMs: 120_000 },
    { startMs: START + 1, endMs: START + 2 * DAY + 1 },
    { startMs: 0, endMs: DAY },
  ])("rejects unsupported Horizon grids: %j", async (override) => {
    await expect(
      new HorizonHistoryClient(horizonFetch()).getPrices({
        ...request,
        ...override,
      })
    ).rejects.toThrow(RangeError);
  });

  it.each(["UNKNOWN", "MISSING_QUOTE"])(
    "rejects unknown assets or invalid quote mappings: %s",
    async (asset) => {
      const client = new HorizonHistoryClient(
        horizonFetch(),
        asset === "MISSING_QUOTE" ? { assets: { USDC: "native" } } : {}
      );
      await expect(
        client.getPrices({ ...request, asset })
      ).rejects.toBeInstanceOf(MissingSourceDataError);
    }
  );

  it.each(
    [
      [],
      horizonFixture.response._embedded.records.slice(0, 1),
      horizonFixture.response._embedded.records.slice(1, 3),
      [
        horizonFixture.response._embedded.records[0]!,
        horizonFixture.response._embedded.records[2]!,
      ],
    ].map((records) => ({ records }))
  )(
    "rejects empty, short, late-starting and internally missing history",
    async ({ records }) => {
      const fetcher = vi.fn<HistoryFetch>(async () =>
        json({ _embedded: { records } })
      );
      await expect(
        new HorizonHistoryClient(fetcher).getPrices(request)
      ).rejects.toBeInstanceOf(MissingSourceDataError);
    }
  );

  it("rejects a page which makes no progress", async () => {
    const fetcher = vi.fn<HistoryFetch>(async () =>
      json({
        _embedded: { records: [horizonFixture.response._embedded.records[0]] },
      })
    );
    await expect(
      new HorizonHistoryClient(fetcher).getPrices(request)
    ).rejects.toBeInstanceOf(MissingSourceDataError);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe("DeFiLlama history", () => {
  it("normalizes recorded price timestamps without looking ahead and retains provenance", async () => {
    const fetcher = llamaFetch();
    const points = await new DeFiLlamaHistoryClient(fetcher).getPrices(request);
    expect(points.map((p) => p.value.toString())).toEqual([
      "0.1241500",
      "0.1208853",
      "0.1169857",
    ]);
    expect(points[0]!.observedTimestampMs).toBe(1796083207000);
    expect(points.every((p) => p.observedTimestampMs <= p.timestampMs)).toBe(
      true
    );
    const url = new URL(String(fetcher.mock.calls[0]![0]));
    expect(decodeURIComponent(url.pathname)).toBe("/chart/coingecko:stellar");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      start: "1796083200",
      span: "5",
      period: "1d",
    });
    expect(
      points.every((p) => p.source === "defillama" && p.requestUrl === url.href)
    ).toBe(true);
  });

  it("uses recorded pool APY history, filters to the window, and converts percentages to fractions", async () => {
    const fetcher = llamaFetch();
    const points = await new DeFiLlamaHistoryClient(fetcher).getRates(
      rateRequest,
      "blend"
    );
    expect(points.map((p) => p.value.toString())).toEqual([
      "0.0238883",
      "0.0229376",
      "0.0220407",
      "0.0000174",
    ]);
    expect(points.map((p) => p.timestampMs)).toEqual(
      [0, 1, 2, 3].map((day) => rateRequest.startMs + day * DAY)
    );
    expect(fetcher.mock.calls[0]![0]).toBe(rateFixture.requestUrl);
  });

  it.each([
    [3_600_000, "1h"],
    [60_000, "1m"],
  ] as const)(
    "uses provider-supported period units for %s ms",
    async (stepMs, period) => {
      const prices = priceFixture.response.coins[
        "coingecko:stellar"
      ].prices.map((p, index) => ({
        ...p,
        timestamp: (START - stepMs + index * stepMs) / 1000,
      }));
      const fetcher = vi.fn<HistoryFetch>(async () =>
        json({ coins: { "coingecko:stellar": { prices } } })
      );
      await new DeFiLlamaHistoryClient(fetcher).getPrices({
        ...request,
        stepMs,
        endMs: START + 2 * stepMs,
      });
      expect(
        new URL(String(fetcher.mock.calls[0]![0])).searchParams.get("period")
      ).toBe(period);
    }
  );

  it("accepts explicit coin and pool mappings without retaining mutable caller options", async () => {
    const options = {
      coins: { CUSTOM: "custom:coin" },
      pools: { "custom:CUSTOM": "custom-pool" },
    };
    const fetcher = vi.fn<HistoryFetch>(async (url) =>
      String(url).includes("yields")
        ? json(rateFixture.response)
        : json({
            coins: {
              "custom:coin": priceFixture.response.coins["coingecko:stellar"],
            },
          })
    );
    const client = new DeFiLlamaHistoryClient(fetcher, options);
    options.coins.CUSTOM = "changed";
    options.pools["custom:CUSTOM"] = "changed";
    await client.getPrices({ ...request, asset: "CUSTOM" });
    await client.getRates({ ...rateRequest, asset: "CUSTOM" }, "custom");
    expect(String(fetcher.mock.calls[0]![0])).toContain("custom%3Acoin");
    expect(fetcher.mock.calls[1]![0]).toBe(
      "https://yields.llama.fi/chart/custom-pool"
    );
  });

  it("ignores null APYs without manufacturing a zero rate", async () => {
    const data = structuredClone(rateFixture.response);
    data.data[0]!.apy = null as unknown as number;
    const client = new DeFiLlamaHistoryClient(
      vi.fn<HistoryFetch>().mockResolvedValue(json(data))
    );
    await expect(client.getRates(rateRequest, "blend")).rejects.toBeInstanceOf(
      MissingSourceDataError
    );
  });

  it("rejects rate gaps beyond the documented daily tolerance", async () => {
    const data = {
      ...rateFixture.response,
      data: [
        rateFixture.response.data[0],
        rateFixture.response.data[rateFixture.response.data.length - 1],
      ],
    };
    await expect(
      new DeFiLlamaHistoryClient(
        vi.fn<HistoryFetch>().mockResolvedValue(json(data))
      ).getRates(rateRequest, "blend")
    ).rejects.toBeInstanceOf(MissingSourceDataError);
  });

  it("rejects unknown coin and protocol mappings with asset and window context", async () => {
    const client = new DeFiLlamaHistoryClient(llamaFetch());
    await expect(
      client.getPrices({ ...request, asset: "NOCOIN" })
    ).rejects.toMatchObject({
      name: "MissingSourceDataError",
      asset: "NOCOIN",
      source: "defillama",
      window: { start: new Date(START).toISOString() },
    });
    await expect(
      client.getRates(rateRequest, "unindexed")
    ).rejects.toMatchObject({
      name: "MissingSourceDataError",
      source: "unindexed",
    });
  });

  it.each([
    { coins: {} },
    { coins: { "coingecko:stellar": { prices: [] } } },
    {
      coins: {
        "coingecko:stellar": {
          prices: priceFixture.response.coins["coingecko:stellar"].prices.slice(
            0,
            2
          ),
        },
      },
    },
  ])("rejects missing or short coin history", async (response) => {
    await expect(
      new DeFiLlamaHistoryClient(
        vi.fn<HistoryFetch>().mockResolvedValue(json(response))
      ).getPrices(request)
    ).rejects.toBeInstanceOf(MissingSourceDataError);
  });

  it.each([
    { startMs: 0, endMs: DAY },
    { stepMs: 1001, endMs: START + 2002 },
  ])("rejects unsupported time grids", async (override) => {
    await expect(
      new DeFiLlamaHistoryClient(llamaFetch()).getPrices({
        ...request,
        ...override,
      })
    ).rejects.toThrow(RangeError);
  });
});

describe("history cache and validation", () => {
  it("coalesces concurrent requests, freezes snapshots, and never refetches successful keys", async () => {
    const fetcher = llamaFetch();
    const client = new DeFiLlamaHistoryClient(fetcher);
    const [first, second] = await Promise.all([
      client.getPrices(request),
      client.getPrices({ ...request }),
    ]);
    expect(first).toBe(second);
    expect(await client.getPrices(request)).toBe(first);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first[0])).toBe(true);
    expect(Object.isFrozen(first[0]!.value)).toBe(true);
    await new DeFiLlamaHistoryClient(fetcher).getPrices(request);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("separates cache entries by window, resolution, scale, asset and kind", async () => {
    const fetcher = vi.fn<HistoryFetch>(async (url) =>
      String(url).includes("yields")
        ? json(rateFixture.response)
        : json({
            coins: {
              ...priceFixture.response.coins,
              "coingecko:usd-coin":
                priceFixture.response.coins["coingecko:stellar"],
            },
          })
    );
    const client = new DeFiLlamaHistoryClient(fetcher);
    for (const override of [
      {},
      { endMs: START + DAY },
      { stepMs: 2 * DAY },
      { scale: 8 },
      { asset: "USDC" },
    ])
      await client.getPrices({ ...request, ...override });
    await client.getRates(rateRequest, "blend");
    expect(fetcher).toHaveBeenCalledTimes(6);
  });

  it("does not cache missing history or transport failures", async () => {
    const fetcher = vi
      .fn<HistoryFetch>()
      .mockResolvedValueOnce(json({ coins: {} }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(llamaFetch());
    const client = new DeFiLlamaHistoryClient(fetcher);
    await expect(client.getPrices(request)).rejects.toBeInstanceOf(
      MissingSourceDataError
    );
    await expect(client.getPrices(request)).rejects.toThrow("offline");
    await expect(client.getPrices(request)).resolves.toHaveLength(3);
  });

  it("reports HTTP failures with request provenance", async () => {
    const fetcher = vi
      .fn<HistoryFetch>()
      .mockResolvedValue(new Response("", { status: 429 }));
    await expect(
      new DeFiLlamaHistoryClient(fetcher).getPrices(request)
    ).rejects.toThrow(/coins\.llama\.fi.*HTTP 429/);
  });

  it.each([
    { coins: null },
    {
      coins: { "coingecko:stellar": { prices: [{ timestamp: -1, price: 1 }] } },
    },
    {
      coins: {
        "coingecko:stellar": {
          prices: [{ timestamp: 1796083200, price: "bad" }],
        },
      },
    },
  ])("validates external responses", async (response) => {
    await expect(
      new DeFiLlamaHistoryClient(
        vi.fn<HistoryFetch>().mockResolvedValue(json(response))
      ).getPrices(request)
    ).rejects.toThrow();
  });

  it.each([
    { stepMs: 0 },
    { scale: 31 },
    { endMs: START - DAY },
    { endMs: START + 1 },
  ])("validates requests before fetching: %j", (override) => {
    const fetcher = llamaFetch();
    expect(() =>
      new DeFiLlamaHistoryClient(fetcher).getPrices({ ...request, ...override })
    ).toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("native scenario history", () => {
  const scenario = parseScenario({
    window: {
      start: "2026-12-13T00:00:00Z",
      end: "2026-12-16T00:00:00Z",
      step: "P1D",
    },
    assets: ["USDC"],
    source: { price: "horizon", rate: "blend" },
    startingCapital: "1000",
    strategy: {
      id: "buy-and-hold",
      version: "1.0.0",
      params: { asset: "USDC" },
    },
    seed: "history",
  });
  it("resolves without preloaded data, retains provenance, and reuses the injected client", async () => {
    const fetcher = llamaFetch();
    const historyClients = {
      horizon: new HorizonHistoryClient(fetcher),
      defillama: new DeFiLlamaHistoryClient(fetcher),
    };
    const first = await resolveScenarioSources(scenario, {
      historyClients,
      strict: true,
    });
    const second = await resolveScenarioSources(scenario, { historyClients });
    expect(
      first.prices.getSpotPrice("USDC", rateRequest.startMs).toString()
    ).toBe("1");
    expect(first.accrual?.cashRateAnnual?.toString()).toBe("0.0238883");
    expect(first.history?.["rate:blend"]).toBe(second.history?.["rate:blend"]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not fetch adapters for supplied history, including empty history", async () => {
    const fetcher = llamaFetch();
    const historyClients = {
      horizon: new HorizonHistoryClient(fetcher),
      defillama: new DeFiLlamaHistoryClient(fetcher),
    };
    await expect(
      resolveScenarioSources(scenario, { historicalData: [], historyClients })
    ).rejects.toBeInstanceOf(MissingSourceDataError);
    const rows = [rateRequest.startMs, rateRequest.endMs].flatMap(
      (timestamp) => [
        { asset: "USDC", timestamp, price: "1" },
        { asset: "blend", timestamp, rate: "0.05" },
      ]
    );
    const result = await resolveScenarioSources(scenario, {
      historicalData: rows,
      historyClients,
    });
    expect(result.history).toBeUndefined();
    expect(result.accrual?.cashRateAnnual?.toString()).toBe("0.05");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("resolves DeFiLlama spot and an independent Horizon hedge before execution", async () => {
    const s = parseScenario({
      ...scenario,
      window: {
        start: new Date(START).toISOString(),
        end: new Date(START + 2 * DAY).toISOString(),
        step: "P1D",
      },
      assets: ["XLM"],
      source: { price: "defillama", hedge: "horizon", rate: "blend" },
    });
    const rateData = {
      status: "success",
      data: [0, 1, 2, 3, 4].map((i) => ({
        timestamp: new Date(START - DAY + i * DAY).toISOString(),
        apy: 5,
      })),
    };
    const llama = new DeFiLlamaHistoryClient(
      vi.fn<HistoryFetch>(async (url) =>
        json(String(url).includes("yields") ? rateData : priceFixture.response)
      ),
      { pools: { "blend:XLM": "fixture-pool" } }
    );
    const result = await resolveScenarioSources(s, {
      historyClients: {
        defillama: llama,
        horizon: new HorizonHistoryClient(horizonFetch()),
      },
      strict: true,
    });
    expect(result.prices.getSpotPrice("XLM", START).toString()).toBe("0.12415");
    expect(result.hedgePrices?.getSpotPrice("XLM", START).toString()).toBe(
      horizonFixture.response._embedded.records[0]!.close
    );
    expect(result.history?.["price:hedge:XLM"]?.[0]?.source).toBe("horizon");
  });
});
