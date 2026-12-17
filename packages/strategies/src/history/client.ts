import { z } from "zod";
import { Decimal } from "../decimal";
import { MissingSourceDataError } from "../source-error";

const RequestSchema = z
  .object({
    asset: z.string().min(1),
    startMs: z.number().int().nonnegative(),
    endMs: z.number().int().nonnegative(),
    stepMs: z.number().int().positive(),
    scale: z.number().int().min(1).max(30).default(7),
  })
  .refine(
    (r) =>
      r.endMs >= r.startMs &&
      (r.endMs - r.startMs) % r.stepMs === 0 &&
      (r.endMs - r.startMs) / r.stepMs < 100_000
  );

export type HistoryRequest = z.input<typeof RequestSchema>;
export interface HistoryPoint {
  readonly timestampMs: number;
  readonly observedTimestampMs: number;
  readonly value: Decimal;
  readonly source: "horizon" | "defillama";
  readonly requestUrl: string;
}
export type HistoryFetch = typeof fetch;
export type Observation = Omit<HistoryPoint, "observedTimestampMs">;
export const ValueSchema = z.union([
  z
    .string()
    .max(100)
    .regex(/^\d+(\.\d+)?$/),
  z.number().nonnegative().max(1e15),
]);
export const TimestampSchema = z
  .union([z.string().regex(/^\d+$/), z.number()])
  .transform(Number)
  .pipe(z.number().int().nonnegative().max(8.64e15));

export function historyDecimal(value: string | number, scale: number): Decimal {
  return Decimal.fromString(
    typeof value === "number" ? value.toFixed(scale) : value,
    scale
  );
}

export function missingHistory(
  r: HistoryRequest,
  source: string
): MissingSourceDataError {
  return new MissingSourceDataError({
    asset: r.asset,
    source,
    window: {
      start: new Date(r.startMs).toISOString(),
      end: new Date(r.endMs).toISOString(),
    },
  });
}

/** Successful snapshots live for this client instance's lifetime; failed requests can be retried. */
export abstract class HistoryClient {
  private readonly cache = new Map<string, Promise<readonly HistoryPoint[]>>();
  constructor(protected readonly fetcher: HistoryFetch) {}

  protected async read<T>(url: string, schema: z.ZodType<T>): Promise<T> {
    const response = await this.fetcher(url, {
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok)
      throw new Error(`History request ${url} failed: HTTP ${response.status}`);
    return schema.parse(await response.json());
  }

  protected cached(
    input: HistoryRequest,
    source: HistoryPoint["source"],
    kind: string,
    load: (request: z.output<typeof RequestSchema>) => Promise<Observation[]>,
    maxAgeMs = input.stepMs
  ): Promise<readonly HistoryPoint[]> {
    const r = RequestSchema.parse(input);
    const key = JSON.stringify([
      source,
      kind,
      r.asset,
      r.startMs,
      r.endMs,
      r.stepMs,
      r.scale,
    ]);
    const existing = this.cache.get(key);
    if (existing) return existing;
    const pending = Promise.resolve()
      .then(() => load(r))
      .then((observations) => {
        const sorted = observations.sort(
          (a, b) => a.timestampMs - b.timestampMs
        );
        if (
          !sorted.length ||
          sorted[0]!.timestampMs > r.startMs ||
          sorted[sorted.length - 1]!.timestampMs < r.endMs
        ) {
          throw missingHistory(r, source);
        }
        const points: HistoryPoint[] = [];
        let index = 0;
        for (
          let timestampMs = r.startMs;
          timestampMs <= r.endMs;
          timestampMs += r.stepMs
        ) {
          while (
            index + 1 < sorted.length &&
            sorted[index + 1]!.timestampMs <= timestampMs
          )
            index++;
          const point = sorted[index]!;
          if (timestampMs - point.timestampMs >= maxAgeMs)
            throw missingHistory(r, source);
          points.push(
            Object.freeze({
              ...point,
              value: Object.freeze(point.value),
              observedTimestampMs: point.timestampMs,
              timestampMs,
            })
          );
        }
        return Object.freeze(points);
      })
      .catch((error: unknown) => {
        this.cache.delete(key);
        throw error;
      });
    this.cache.set(key, pending);
    return pending;
  }
}
