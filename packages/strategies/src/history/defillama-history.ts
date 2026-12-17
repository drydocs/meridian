import { z } from "zod";
import { KNOWN_POOLS } from "@meridian/stellar-sdk-helpers";
import { Decimal } from "../decimal";
import {
  HistoryClient,
  ValueSchema,
  historyDecimal,
  missingHistory,
  type HistoryFetch,
  type HistoryRequest,
} from "./client";

const PricesSchema = z.object({
  coins: z.record(
    z.string(),
    z.object({
      prices: z.array(
        z.object({
          timestamp: z.number().int().nonnegative(),
          price: ValueSchema,
        })
      ),
    })
  ),
});
const RatesSchema = z.object({
  status: z.literal("success"),
  data: z.array(
    z.object({
      timestamp: z.iso.datetime(),
      apy: ValueSchema.nullable(),
    })
  ),
});
export interface DeFiLlamaHistoryOptions {
  readonly coins?: Readonly<Record<string, string>>;
  /** DeFiLlama pool UUIDs keyed by protocol:asset, e.g. blend:USDC. */
  readonly pools?: Readonly<Record<string, string>>;
}

/** DeFiLlama prices are USD quotes; yield history is mainnet market data, even for testnet simulations. */
export class DeFiLlamaHistoryClient extends HistoryClient {
  private readonly coins: Readonly<Record<string, string>>;
  private readonly pools: Readonly<Record<string, string>>;
  constructor(
    fetcher: HistoryFetch = fetch,
    options: DeFiLlamaHistoryOptions = {}
  ) {
    super(fetcher);
    this.coins = {
      USDC: "coingecko:usd-coin",
      EURC: "coingecko:euro-coin",
      XLM: "coingecko:stellar",
      ...options.coins,
    };
    const pools: Record<string, string> = {};
    for (const [id, pool] of Object.entries(KNOWN_POOLS.mainnet)) {
      if (/^[0-9a-f-]{36}$/.test(id) && pool.asset)
        pools[`${pool.protocol}:${pool.asset}`] ??= id;
    }
    this.pools = { ...pools, ...options.pools };
  }

  getPrices(input: HistoryRequest) {
    return this.cached(input, "defillama", "price", async (r) => {
      const coin = this.coins[r.asset];
      if (!coin) throw missingHistory(r, "defillama");
      if (r.stepMs % 60_000 || r.startMs < r.stepMs)
        throw new RangeError(
          "DeFiLlama history requires whole-minute resolution and a lookback interval"
        );
      const url = new URL(
        `https://coins.llama.fi/chart/${encodeURIComponent(coin)}`
      );
      url.searchParams.set("start", String((r.startMs - r.stepMs) / 1000));
      url.searchParams.set(
        "span",
        String((r.endMs - r.startMs) / r.stepMs + 3)
      );
      const period =
        r.stepMs % 86_400_000 === 0
          ? `${r.stepMs / 86_400_000}d`
          : r.stepMs % 3_600_000 === 0
            ? `${r.stepMs / 3_600_000}h`
            : `${r.stepMs / 60_000}m`;
      url.searchParams.set("period", period);
      const data = await this.read(url.href, PricesSchema);
      return (data.coins[coin]?.prices ?? []).map((p) => ({
        timestampMs: p.timestamp * 1000,
        value: historyDecimal(p.price, r.scale),
        source: "defillama" as const,
        requestUrl: url.href,
      }));
    });
  }

  getRates(input: HistoryRequest, protocol: string) {
    return this.cached(
      input,
      "defillama",
      `rate:${protocol}`,
      async (r) => {
        const pool = this.pools[`${protocol}:${r.asset}`];
        if (!pool) throw missingHistory(r, protocol);
        const url = `https://yields.llama.fi/chart/${encodeURIComponent(pool)}`;
        const data = await this.read(url, RatesSchema);
        return data.data
          .filter((p) => p.apy !== null)
          .map((p) => ({
            timestampMs: Date.parse(p.timestamp),
            value: Decimal.fromString(
              historyDecimal(p.apy!, r.scale + 2)
                .div("100")
                .toString(),
              r.scale
            ),
            source: "defillama" as const,
            requestUrl: url,
          }));
      },
      2 * 86_400_000
    );
  }
}
