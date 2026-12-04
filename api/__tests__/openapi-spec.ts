import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { load } from "js-yaml";

export const SPEC_PATH = resolve(__dirname, "../../docs/openapi.yaml");

export const HTTP_METHODS = ["get", "post", "put", "patch", "delete"] as const;

export type JsonObject = Record<string, unknown>;

export function loadSpec(): JsonObject {
  return load(readFileSync(SPEC_PATH, "utf8")) as JsonObject;
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Resolves a local `#/...` JSON pointer against the spec document. */
export function resolveRef(spec: JsonObject, ref: string): unknown {
  if (!ref.startsWith("#/")) {
    throw new Error(`Only internal references are supported, got ${ref}`);
  }
  let node: unknown = spec;
  for (const part of ref.slice(2).split("/")) {
    const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isObject(node) || !(key in node)) {
      throw new Error(`Unresolved reference ${ref}`);
    }
    node = node[key];
  }
  return node;
}

/** Every `$ref` string found anywhere in the document. */
export function collectRefs(node: unknown, found: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, found);
  } else if (isObject(node)) {
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string") found.push(value);
      else collectRefs(value, found);
    }
  }
  return found;
}

function dereference(spec: JsonObject, node: unknown): unknown {
  let current = node;
  while (isObject(current) && typeof current.$ref === "string") {
    current = resolveRef(spec, current.$ref);
  }
  return current;
}

export interface DocumentedOperation {
  path: string;
  method: string;
  operation: JsonObject;
}

function templateToRegExp(template: string): RegExp {
  const pattern = template
    .split(/(\{[^}]+\})/)
    .map((part) =>
      part.startsWith("{")
        ? "[^/]+"
        : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    )
    .join("");
  return new RegExp(`^${pattern}$`);
}

function findPath(spec: JsonObject, url: string): string | undefined {
  const pathname = url.split("?")[0] ?? url;
  return Object.keys(spec.paths as JsonObject).find((path) =>
    templateToRegExp(path).test(pathname)
  );
}

/** Finds the documented operation for a concrete request URL. */
export function findOperation(
  spec: JsonObject,
  method: string,
  url: string
): DocumentedOperation | undefined {
  const pathname = url.split("?")[0] ?? url;
  const paths = spec.paths as Record<string, JsonObject>;
  for (const [path, item] of Object.entries(paths)) {
    if (!templateToRegExp(path).test(pathname)) continue;
    const operation = item[method.toLowerCase()];
    if (isObject(operation)) return { path, method, operation };
  }
  return undefined;
}

/**
 * Asserts that a real response is one the document describes: the status code
 * is documented, and when the documented JSON body is an object schema, every
 * `required` key is present.
 */
export function assertDocumentedResponse(
  spec: JsonObject,
  request: { method: string; url: string },
  response: { status: number; body: unknown }
): void {
  const label = `${request.method} ${request.url}`;
  const found = findOperation(spec, request.method, request.url);
  // A method the route does not document must be refused with 405.
  if (!found && response.status === 405 && findPath(spec, request.url)) return;
  if (!found) {
    throw new Error(`${label} is not documented in docs/openapi.yaml`);
  }

  const responses = found.operation.responses as JsonObject;
  const documented = responses[String(response.status)] ?? responses.default;
  if (documented === undefined) {
    throw new Error(
      `${label} returned ${response.status}, which ${found.path} does not document (documented: ${Object.keys(responses).join(", ")})`
    );
  }

  const content = (dereference(spec, documented) as JsonObject).content;
  if (!isObject(content) || !isObject(content["application/json"])) return;
  const schema = dereference(
    spec,
    (content["application/json"] as JsonObject).schema
  );
  if (!isObject(schema)) return;

  // A oneOf body has to satisfy at least one branch; the error names the
  // branch that was closest.
  const branches = Array.isArray(schema.oneOf)
    ? (schema.oneOf as unknown[]).map((branch) => dereference(spec, branch))
    : [schema];
  const requirements = branches
    .filter(isObject)
    .map((branch) => branch.required)
    .filter((required): required is string[] => Array.isArray(required));
  if (requirements.length === 0) return;

  if (!isObject(response.body)) {
    throw new Error(
      `${label} returned ${response.status} with a non-object body, but the document requires an object`
    );
  }
  const body = response.body;
  const missingPerBranch = requirements.map((required) =>
    required.filter((key) => !(key in body))
  );
  if (missingPerBranch.some((missing) => missing.length === 0)) return;
  const closest = missingPerBranch.reduce((best, missing) =>
    missing.length < best.length ? missing : best
  );
  throw new Error(
    `${label} returned ${response.status} without documented required keys: ${closest.join(", ")}`
  );
}
