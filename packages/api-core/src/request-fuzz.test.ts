/**
 * Property tests for request body parsing in @meridian/api-core.
 *
 * Every public route runs its body through a zod schema with `safeParse`. For
 * a malformed body the schema must return `{ success: false }` with an error
 * and never throw, and `handleSubmitRequest` must answer with a 400 instead of
 * an uncaught exception or a 500.
 *
 * Random cases come from a seeded generator so every CI run is identical.
 * Set `FUZZ_TRIALS` to run more of them locally, for example:
 *
 *   FUZZ_TRIALS=20000 pnpm --filter @meridian/api-core test request-fuzz
 */

import { describe, expect, it } from "vitest";
import {
  DepositRequestSchema,
  WithdrawRequestSchema,
  TrustlineRequestSchema,
  SubmitRequestSchema,
} from "@meridian/shared";
import { handleSubmitRequest } from "./tx";

const FUZZ_SEED = 0xdeadbeef;
const TRIALS = Number.parseInt(process.env.FUZZ_TRIALS ?? "256", 10);

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomString(rng: () => number, maxLength: number): string {
  const length = Math.floor(rng() * maxLength);
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(32 + Math.floor(rng() * 94));
  }
  return out;
}

function randomValue(rng: () => number, depth = 0): unknown {
  if (depth > 4) return null;
  switch (Math.floor(rng() * 10)) {
    case 0:
      return null;
    case 1:
      return undefined;
    case 2:
      return rng() > 0.5;
    case 3:
      return randomString(rng, 300);
    case 4:
      return Math.floor(rng() * 1e9) - 5e8;
    case 5:
      return rng() * 1e12 - 5e11;
    case 6:
      return Array.from({ length: Math.floor(rng() * 5) }, () =>
        randomValue(rng, depth + 1)
      );
    case 7: {
      const obj: Record<string, unknown> = {};
      for (let i = 0; i < Math.floor(rng() * 5); i += 1) {
        obj[randomString(rng, 8)] = randomValue(rng, depth + 1);
      }
      return obj;
    }
    case 8:
      return "__proto__";
    default:
      return JSON.parse(
        '{"__proto__":{"polluted":true},"constructor":"Object"}'
      );
  }
}

const SCHEMAS = {
  DepositRequestSchema,
  WithdrawRequestSchema,
  TrustlineRequestSchema,
  SubmitRequestSchema,
} as const;

const MALFORMED_BODIES: Array<[string, unknown]> = [
  ["null", null],
  ["undefined", undefined],
  ["an empty object", {}],
  ["an empty string", ""],
  ["an array", []],
  [
    "a prototype pollution shape",
    JSON.parse('{"__proto__":{"polluted":true}}'),
  ],
  ["a numeric amount", { walletAddress: "G", vaultId: "V", amount: 1 }],
  [
    "an oversized address",
    { walletAddress: "G".repeat(10_000), vaultId: "V", amount: "1" },
  ],
];

describe.each(Object.entries(SCHEMAS))("%s", (_name, schema) => {
  it.each(MALFORMED_BODIES)("rejects %s without throwing", (_label, input) => {
    const result = schema.safeParse(input);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues.length).toBeGreaterThan(0);
  });

  it(`rejects ${TRIALS} random values without throwing`, () => {
    const rng = mulberry32(FUZZ_SEED);
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const result = schema.safeParse(randomValue(rng));
      expect(result.success).toBe(false);
    }
  });
});

describe("handleSubmitRequest", () => {
  it.each([
    ["an empty xdr", { xdr: "" }],
    ["an oversized xdr", { xdr: "A".repeat(10_001) }],
    ["a non-string xdr", { xdr: 42 }],
    ["a missing xdr", {}],
  ])("answers 400 for %s", async (_label, body) => {
    const result = await handleSubmitRequest(body);
    expect(result.status).toBe(400);
  });

  it(`answers 400 for ${TRIALS} random xdr strings`, async () => {
    const rng = mulberry32(FUZZ_SEED + 1);
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const xdr = randomString(rng, 400) || "A";
      const result = await handleSubmitRequest({ xdr });
      expect(result.status).toBe(400);
    }
  });
});
