import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { INTERNAL_CONTRACT_ERRORS, USER_FIXABLE_CONTRACT_ERRORS } from "./tx";

const ERRORS_RS = readFileSync(
  new URL("../../contracts/vault/src/errors.rs", import.meta.url),
  "utf8"
);

/** Every `Name = N,` variant of the vault's ContractError enum. */
function contractErrorVariants(source: string): [name: string, code: number][] {
  return [...source.matchAll(/^\s*([A-Z]\w*)\s*=\s*(\d+),/gm)].map(
    ([, name, code]) => [name!, Number(code)]
  );
}

/** Variants listed in neither table, or in both. */
function undecidedVariants(source: string): string[] {
  return contractErrorVariants(source)
    .filter(
      ([, code]) =>
        code in USER_FIXABLE_CONTRACT_ERRORS ===
        INTERNAL_CONTRACT_ERRORS.has(code)
    )
    .map(([name, code]) => `${name} = ${code}`);
}

describe("vault contract error tables", () => {
  it("decides every code in errors.rs exactly once", () => {
    expect(contractErrorVariants(ERRORS_RS).length).toBeGreaterThan(0);
    expect(undecidedVariants(ERRORS_RS)).toEqual([]);
  });

  it("lists no code that errors.rs does not define", () => {
    const defined = new Set(
      contractErrorVariants(ERRORS_RS).map(([, code]) => code)
    );
    const listed = [
      ...Object.keys(USER_FIXABLE_CONTRACT_ERRORS).map(Number),
      ...INTERNAL_CONTRACT_ERRORS,
    ];
    expect(listed.filter((code) => !defined.has(code))).toEqual([]);
  });

  it("reports a new contract error that is in neither table", () => {
    const next = ERRORS_RS.replace(/\}\s*$/, "    SomethingNew = 999,\n}\n");
    expect(undecidedVariants(next)).toEqual(["SomethingNew = 999"]);
  });
});
