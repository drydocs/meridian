import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

const SOURCE_PATH = join(ROOT, "packages", "shared", "constants.json");
const RUST_OUT_PATH = join(
  ROOT,
  "packages",
  "contracts",
  "adapter-common",
  "src",
  "shared_constants.rs"
);
const TS_OUT_PATH = join(
  ROOT,
  "packages",
  "shared",
  "src",
  "generated",
  "contract-constants.ts"
);
const SH_OUT_PATH = join(ROOT, "scripts", "lib", "contract-constants.sh");

type RustIntType = "u32" | "i128";

interface ConstantDef {
  type: RustIntType;
  value: number;
  description: string;
}

interface ConstantsFile {
  $comment?: string;
  constants: Record<string, ConstantDef>;
}

const VALID_NAME = /^[A-Z][A-Z0-9_]*$/;
const VALID_TYPES = new Set<RustIntType>(["u32", "i128"]);

function loadConstants(): Array<[string, ConstantDef]> {
  const raw = readFileSync(SOURCE_PATH, "utf8");
  const parsed = JSON.parse(raw) as ConstantsFile;

  if (
    !parsed ||
    typeof parsed !== "object" ||
    !parsed.constants ||
    typeof parsed.constants !== "object"
  ) {
    throw new Error(
      "packages/shared/constants.json must have a 'constants' object"
    );
  }

  const entries: Array<[string, ConstantDef]> = [];
  for (const [name, def] of Object.entries(parsed.constants)) {
    if (!VALID_NAME.test(name)) {
      throw new Error(`Invalid constant name: ${name}`);
    }
    if (!def || typeof def !== "object") {
      throw new Error(`Invalid definition for ${name}`);
    }
    if (!VALID_TYPES.has(def.type)) {
      throw new Error(`Unsupported type '${String(def.type)}' for ${name}`);
    }
    if (typeof def.value !== "number" || !Number.isSafeInteger(def.value)) {
      throw new Error(`Value for ${name} must be a safe integer`);
    }
    if (def.type === "u32" && (def.value < 0 || def.value > 0xffffffff)) {
      throw new Error(`Value for u32 constant ${name} is out of range`);
    }
    if (
      typeof def.description !== "string" ||
      def.description.trim().length === 0 ||
      def.description.includes("\n")
    ) {
      throw new Error(
        `Description for ${name} must be a non-empty single line`
      );
    }
    entries.push([name, def]);
  }

  return entries;
}

function generateRust(entries: Array<[string, ConstantDef]>): string {
  const lines = [
    "// Auto-generated from packages/shared/constants.json by `pnpm generate:constants`.",
    "// Do not edit by hand.",
    "",
  ];

  for (const [name, def] of entries) {
    lines.push(`/// ${def.description}`);
    lines.push(`pub const ${name}: ${def.type} = ${def.value};`);
  }

  return lines.join("\n") + "\n";
}

function generateTypeScript(entries: Array<[string, ConstantDef]>): string {
  const lines = [
    "// Auto-generated from packages/shared/constants.json by `pnpm generate:constants`.",
    "// Do not edit by hand.",
    "",
  ];

  for (const [name, def] of entries) {
    lines.push(`/** ${def.description} */`);
    lines.push(`export const ${name} = ${def.value};`);
  }

  return lines.join("\n") + "\n";
}

function generateShell(entries: Array<[string, ConstantDef]>): string {
  const lines = [
    "# shellcheck shell=bash",
    "# shellcheck disable=SC2034 # constants are consumed by the scripts that source this file",
    "# Auto-generated from packages/shared/constants.json by `pnpm generate:constants`.",
    "# Do not edit by hand.",
    "",
  ];

  for (const [name, def] of entries) {
    lines.push(`# ${def.description}`);
    lines.push(`readonly ${name}=${def.value}`);
  }

  return lines.join("\n") + "\n";
}

function writeOutput(outPath: string, content: string, label: string): void {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, content, "utf8");
  console.log(`Wrote ${label}`);
}

function main(): void {
  const entries = loadConstants();
  writeOutput(
    RUST_OUT_PATH,
    generateRust(entries),
    "packages/contracts/adapter-common/src/shared_constants.rs"
  );
  writeOutput(
    TS_OUT_PATH,
    generateTypeScript(entries),
    "packages/shared/src/generated/contract-constants.ts"
  );
  writeOutput(
    SH_OUT_PATH,
    generateShell(entries),
    "scripts/lib/contract-constants.sh"
  );
}

main();
