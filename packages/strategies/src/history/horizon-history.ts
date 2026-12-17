import { z } from "zod";
import { EURC_ISSUER, USDC_ISSUER } from "@meridian/shared";
import { Decimal } from "../decimal";
import {
  HistoryClient,
  TimestampSchema,
  ValueSchema,
  historyDecimal,
  missingHistory,
  type HistoryFetch,
  type HistoryRequest,
  type Observation,
} from "./client";

const PageSchema = z.object({
  _embedded: z.object({
    records: z.array(
      z.object({
        timestamp: TimestampSchema,
        close: ValueSchema,
      })
    ),
  }),
});
export type HorizonHistoryAsset =
  { readonly code: string; readonly issuer: string } | "native";
export interface HorizonHistoryOptions {
  readonly network?: "mainnet" | "testnet";
  readonly assets?: Readonly<Record<string, HorizonHistoryAsset>>;
}

/** Reads completed trade buckets in USDC units; USDC itself is the quote unit (1). */
export class HorizonHistoryClient extends HistoryClient {
  private readonly endpoint: string;
  private readonly assets: Readonly<Record<string, HorizonHistoryAsset>>;
  constructor(
    fetcher: HistoryFetch = fetch,
    options: HorizonHistoryOptions = {}
  ) {
    super(fetcher);
    const network = options.network ?? "mainnet";
    this.endpoint =
      network === "testnet"
        ? "https://horizon-testnet.stellar.org"
        : "https://horizon.stellar.org";
    this.assets = Object.fromEntries(
      Object.entries({
        XLM: "native" as const,
        USDC: { code: "USDC", issuer: USDC_ISSUER[network]! },
        EURC: { code: "EURC", issuer: EURC_ISSUER[network]! },
        ...options.assets,
      }).map(([symbol, asset]) => [
        symbol,
        typeof asset === "string" ? asset : { ...asset },
      ])
    );
  }

  getPrices(input: HistoryRequest) {
    return this.cached(input, "horizon", "price", async (r) => {
      if (
        ![
          60_000, 300_000, 900_000, 3_600_000, 86_400_000, 604_800_000,
        ].includes(r.stepMs) ||
        r.startMs % r.stepMs !== 0 ||
        r.startMs < r.stepMs
      ) {
        throw new RangeError(
          "Horizon history requires an epoch-aligned, supported trade aggregation resolution"
        );
      }
      const base = this.assets[r.asset];
      const quote = this.assets.USDC;
      if (!base || !quote || quote === "native")
        throw missingHistory(r, "horizon");
      const url = new URL(`${this.endpoint}/trade_aggregations`);
      for (const [side, asset] of [
        ["base", base],
        ["counter", quote],
      ] as const) {
        url.searchParams.set(
          `${side}_asset_type`,
          asset === "native"
            ? "native"
            : asset.code.length <= 4
              ? "credit_alphanum4"
              : "credit_alphanum12"
        );
        if (asset !== "native") {
          url.searchParams.set(`${side}_asset_code`, asset.code);
          url.searchParams.set(`${side}_asset_issuer`, asset.issuer);
        }
      }
      url.searchParams.set("resolution", String(r.stepMs));
      url.searchParams.set("start_time", String(r.startMs - r.stepMs));
      url.searchParams.set("end_time", String(r.endMs));
      url.searchParams.set("order", "asc");
      url.searchParams.set("limit", "200");
      const points: Observation[] = [];
      if (r.asset === "USDC") {
        for (
          let timestampMs = r.startMs;
          timestampMs <= r.endMs;
          timestampMs += r.stepMs
        ) {
          points.push({
            timestampMs,
            value: Decimal.one(r.scale),
            source: "horizon",
            requestUrl: url.href,
          });
        }
        return points;
      }
      let cursor = r.startMs - r.stepMs;
      while (cursor < r.endMs) {
        url.searchParams.set("start_time", String(cursor));
        const page = await this.read(url.href, PageSchema);
        const records = page._embedded.records;
        if (!records.length) break;
        for (const record of records) {
          // A bucket close is only observable at the end of that bucket.
          points.push({
            timestampMs: record.timestamp + r.stepMs,
            value: historyDecimal(record.close, r.scale),
            source: "horizon",
            requestUrl: url.href,
          });
        }
        const next = Math.max(...records.map((p) => p.timestamp)) + r.stepMs;
        if (next <= cursor) throw missingHistory(r, "horizon");
        cursor = next;
      }
      return points;
    });
  }
}
