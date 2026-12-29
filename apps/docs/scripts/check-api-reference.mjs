import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "../../..");
const SPEC_PATH = join(REPO_ROOT, "docs/openapi.yaml");
const OUTPUT_DIR = join(REPO_ROOT, "apps/docs/api");
const HTTP_METHODS = new Set([
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
]);

function slugify(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function expectedOperations(spec) {
  const expected = new Map();
  for (const [path, pathItem] of Object.entries(spec.paths ?? {})) {
    for (const [method, operation] of Object.entries(pathItem)) {
      if (!HTTP_METHODS.has(method)) continue;
      if (!operation.operationId) {
        throw new Error(
          `Missing operationId for ${method.toUpperCase()} ${path}`
        );
      }
      const tags = operation.tags?.length ? operation.tags : ["Other"];
      for (const tag of tags) {
        const page = `${slugify(tag)}.md`;
        if (!expected.has(page)) expected.set(page, new Set());
        expected.get(page).add(operation.operationId);
      }
    }
  }
  return expected;
}

function main() {
  const spec = parse(readFileSync(SPEC_PATH, "utf8"));
  const expected = expectedOperations(spec);
  const failures = [];
  const actual = new Map();

  let files;
  try {
    files = readdirSync(OUTPUT_DIR).filter(
      (file) => file.endsWith(".md") && file !== "index.md"
    );
  } catch {
    throw new Error(
      `Generated API reference is missing; run "pnpm --filter @meridian/docs generate:api-reference".`
    );
  }

  for (const file of files) {
    const markdown = readFileSync(join(OUTPUT_DIR, file), "utf8");
    const ids = [
      ...markdown.matchAll(/^\*\*Operation ID:\*\* `([^`]+)`$/gm),
    ].map((match) => match[1]);
    actual.set(file, ids);
  }

  for (const [page, expectedIds] of expected) {
    const actualIds = actual.get(page) ?? [];
    const actualCounts = new Map();
    for (const id of actualIds) {
      actualCounts.set(id, (actualCounts.get(id) ?? 0) + 1);
    }
    for (const id of expectedIds) {
      if (!actualCounts.has(id)) {
        failures.push(`Missing operation ${id} from generated page ${page}`);
      } else if (actualCounts.get(id) > 1) {
        failures.push(`Operation ${id} appears more than once in ${page}`);
      }
    }
    for (const id of actualIds) {
      if (!expectedIds.has(id)) {
        failures.push(`Unexpected operation ${id} in generated page ${page}`);
      }
    }
  }

  for (const [page, ids] of actual) {
    if (!expected.has(page)) {
      for (const id of ids) {
        failures.push(`Unexpected operation ${id} in generated page ${page}`);
      }
    }
  }

  if (failures.length > 0) {
    console.error("API reference check failed:\n");
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
  }

  const count = [...expected.values()].reduce(
    (total, operations) => total + operations.size,
    0
  );
  console.log(
    `API reference check passed (${count} operations across ${expected.size} tags).`
  );
}

main();
