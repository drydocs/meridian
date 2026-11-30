/**
 * Fuzz coverage for the XDR and ScVal decoding paths in the SDK helpers.
 *
 * `decodeScVal` reads untrusted values out of RPC event payloads and
 * `submitTx` parses a caller supplied signed transaction envelope. Both must
 * turn malformed input into a typed result (`null` or a rejected `Error`)
 * instead of an uncaught exception or a silently accepted value.
 *
 * Random cases come from a seeded generator so every CI run is identical.
 * Set `FUZZ_TRIALS` to run more of them locally, for example:
 *
 *   FUZZ_TRIALS=20000 pnpm --filter @meridian/stellar-sdk-helpers test fuzz-decoders
 */

import { describe, expect, it } from "vitest";
import { Address, xdr } from "@stellar/stellar-sdk";
import { decodeScVal } from "./admin-history";
import { InvalidTransactionError, submitTx } from "./tx";
import type { StellarNetwork } from "./types";

const FUZZ_SEED = 0xc0ffee;
const TRIALS = Number.parseInt(process.env.FUZZ_TRIALS ?? "256", 10);

const NETWORK: StellarNetwork = {
  network: "testnet",
  rpcUrl: "https://soroban-testnet.stellar.org",
  passphrase: "Test SDF Network ; September 2015",
};

const ADDRESS = "GB3KCWJAISTOJ5IREZN4U45GATMQWBJJ2HPWAK7DBIM2SJLWMDI7KDMZ";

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

function randomBytes(rng: () => number, size: number): Buffer {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) bytes[i] = Math.floor(rng() * 256);
  return Buffer.from(bytes);
}

const VALID_SCVALS: xdr.ScVal[] = [
  Address.fromString(ADDRESS).toScVal(),
  xdr.ScVal.scvSymbol("admin"),
  xdr.ScVal.scvU64(new xdr.Uint64(123456n)),
  xdr.ScVal.scvBool(true),
  xdr.ScVal.scvString("hello"),
  xdr.ScVal.scvU32(42),
];

describe("decodeScVal on malformed input", () => {
  it.each([
    ["an empty string", ""],
    ["whitespace", "   "],
    ["invalid base64 characters", "not-valid-base64!!!"],
    ["a lone padding character", "="],
    ["a truncated discriminant", "AAAA"],
    ["a bool tag with no payload", "AAAAAA=="],
    ["JSON text", '{"switch":"scvAddress"}'],
  ])("returns null for %s", (_label, input) => {
    expect(decodeScVal(input)).toBeNull();
  });

  it("returns null for every truncation of a valid value", () => {
    for (const scVal of VALID_SCVALS) {
      const bytes = scVal.toXDR();
      for (let length = 0; length < bytes.length; length += 1) {
        const truncated = bytes.subarray(0, length).toString("base64");
        expect(decodeScVal(truncated)).toBeNull();
      }
    }
  });

  it("returns null when bytes trail a valid value", () => {
    for (const scVal of VALID_SCVALS) {
      const padded = Buffer.concat([scVal.toXDR(), Buffer.from([1, 2, 3, 4])]);
      expect(decodeScVal(padded.toString("base64"))).toBeNull();
    }
  });

  it(`never throws and only returns well formed values for ${TRIALS} random inputs`, () => {
    const rng = mulberry32(FUZZ_SEED);
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const input = randomBytes(rng, 1 + Math.floor(rng() * 1024)).toString(
        "base64"
      );
      const result = decodeScVal(input);
      if (result === null) continue;
      expect(result.switchName.startsWith("scv")).toBe(true);
    }
  });
});

describe("decodeScVal on valid input", () => {
  it.each([
    ["scvAddress", Address.fromString(ADDRESS).toScVal(), ADDRESS],
    ["scvSymbol", xdr.ScVal.scvSymbol("admin"), "admin"],
    ["scvU64", xdr.ScVal.scvU64(new xdr.Uint64(123456n)), "123456"],
    ["scvBool", xdr.ScVal.scvBool(true), true],
    ["scvString", xdr.ScVal.scvString("hello"), "hello"],
  ])("decodes %s", (switchName, scVal, expected) => {
    expect(decodeScVal(scVal.toXDR("base64"))).toEqual({
      switchName,
      value: expected,
    });
  });

  it("reports an unsupported variant with a null value", () => {
    expect(decodeScVal(xdr.ScVal.scvU32(42).toXDR("base64"))).toEqual({
      switchName: "scvU32",
      value: null,
    });
  });
});

describe("submitTx on malformed transaction envelopes", () => {
  it.each([
    ["an empty string", ""],
    ["invalid base64 characters", "not-valid-base64!!!"],
    ["JSON text", '{"xdr":"AAAA"}'],
    [
      "a valid ScVal that is not an envelope",
      xdr.ScVal.scvBool(true).toXDR("base64"),
    ],
  ])("rejects %s with an InvalidTransactionError", async (_label, input) => {
    await expect(submitTx(input, NETWORK)).rejects.toBeInstanceOf(
      InvalidTransactionError
    );
  });

  it(`rejects ${TRIALS} random envelopes with an InvalidTransactionError`, async () => {
    const rng = mulberry32(FUZZ_SEED + 1);
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const input = randomBytes(rng, 1 + Math.floor(rng() * 512)).toString(
        "base64"
      );
      await expect(submitTx(input, NETWORK)).rejects.toBeInstanceOf(
        InvalidTransactionError
      );
    }
  });
});
