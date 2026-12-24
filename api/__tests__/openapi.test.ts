import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import {
  HTTP_METHODS,
  assertDocumentedResponse,
  collectRefs,
  findOperation,
  loadSpec,
  resolveRef,
  type JsonObject,
} from "./openapi-spec";

const API_ROOT = resolve(__dirname, "../v1");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory()
      ? sourceFiles(full)
      : entry.name.endsWith(".ts")
        ? [full]
        : [];
  });
}

/**
 * Derives the public route list from the files under api/v1. Consolidated
 * handlers ([action].ts and [resource].ts) name their sub-routes inline, so
 * those names are read from the comparisons the handler makes.
 */
function implementedRoutes(): string[] {
  const routes = new Set<string>();
  for (const file of sourceFiles(API_ROOT)) {
    const segments = relative(API_ROOT, file)
      .split(sep)
      .map((part) => part.replace(/\.ts$/, ""))
      .filter((part) => part !== "index");
    const base = `/api/v1/${segments.join("/")}`;
    const last = segments[segments.length - 1];
    if (last === "[action]" || last === "[resource]") {
      const source = readFileSync(file, "utf8");
      const names = new Set<string>();
      for (const match of source.matchAll(
        /\b(?:action|resource)\s*(?:===|!==)\s*"([a-z-]+)"/g
      )) {
        names.add(match[1] as string);
      }
      const table = source.match(/ACTIONS\s*=\s*\{([\s\S]*?)\}\s*as const/);
      for (const match of (table?.[1] ?? "").matchAll(
        /^\s*"?([a-z-]+)"?\s*:/gm
      )) {
        names.add(match[1] as string);
      }
      expect(names.size, `no sub-routes found in ${file}`).toBeGreaterThan(0);
      for (const name of names) {
        routes.add(base.replace(/\[(?:action|resource)\]$/, name));
      }
      // GET on the same dynamic segment looks a transaction up by hash.
      if (source.includes("handleTxStatusRequest(")) {
        routes.add(base.replace(/\[action\]$/, "{hash}"));
      }
      continue;
    }
    routes.add(base.replace(/\[([^\]]+)\]/g, "{$1}"));
  }
  return [...routes].sort();
}

describe("docs/openapi.yaml", () => {
  const spec = loadSpec();
  const paths = spec.paths as Record<string, JsonObject>;

  it("is an OpenAPI 3.1 document", () => {
    expect(spec.openapi).toMatch(/^3\.1\.\d+$/);
    expect(spec.info).toMatchObject({ title: expect.any(String) });
  });

  it("resolves every internal reference", () => {
    const refs = collectRefs(spec);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(() => resolveRef(spec, ref), ref).not.toThrow();
    }
  });

  it("gives every operation a unique id, a tag, and responses", () => {
    const ids = new Set<string>();
    for (const [path, item] of Object.entries(paths)) {
      for (const method of HTTP_METHODS) {
        const operation = item[method] as JsonObject | undefined;
        if (!operation) continue;
        const label = `${method.toUpperCase()} ${path}`;
        expect(operation.operationId, label).toEqual(expect.any(String));
        expect(ids.has(operation.operationId as string), label).toBe(false);
        ids.add(operation.operationId as string);
        expect(operation.tags, label).toEqual(expect.any(Array));
        expect(
          Object.keys(operation.responses as JsonObject).length,
          label
        ).toBeGreaterThan(0);
      }
    }
  });

  it("declares every path parameter in the path template", () => {
    for (const [path, item] of Object.entries(paths)) {
      const templated = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
      for (const method of HTTP_METHODS) {
        const operation = item[method] as JsonObject | undefined;
        if (!operation) continue;
        const declared = ((operation.parameters ?? []) as JsonObject[])
          .filter((p) => p.in === "path")
          .map((p) => p.name);
        expect(declared.sort(), `${method} ${path}`).toEqual(
          [...templated].sort()
        );
      }
    }
  });

  it("documents exactly the routes implemented under api/v1", () => {
    expect(Object.keys(paths).sort()).toEqual(implementedRoutes());
  });

  it("matches concrete request URLs to their templates", () => {
    expect(
      findOperation(spec, "GET", "/api/v1/vaults/meridian-usdc")?.path
    ).toBe("/api/v1/vaults/{vaultId}");
    expect(findOperation(spec, "POST", "/api/v1/vaults/meridian-usdc")).toBe(
      undefined
    );
  });

  describe("response contract checker", () => {
    const request = { method: "GET", url: "/api/v1/vaults" };

    it("accepts a documented status with its required keys", () => {
      expect(() =>
        assertDocumentedResponse(spec, request, {
          status: 200,
          body: {
            vaults: [],
            recommendedVaultId: null,
            recommendedVaultIds: {},
            updatedAt: "2026-11-01T00:00:00.000Z",
            cached: false,
          },
        })
      ).not.toThrow();
    });

    it("rejects an undocumented status code", () => {
      expect(() =>
        assertDocumentedResponse(spec, request, { status: 418, body: {} })
      ).toThrow(/does not document/);
    });

    it("rejects a body that is missing a required key", () => {
      expect(() =>
        assertDocumentedResponse(spec, request, {
          status: 200,
          body: { vaults: [] },
        })
      ).toThrow(
        /required keys: recommendedVaultId, recommendedVaultIds, updatedAt, cached/
      );
    });

    it("rejects an undocumented route", () => {
      expect(() =>
        assertDocumentedResponse(
          spec,
          { method: "GET", url: "/api/v1/nope" },
          { status: 200, body: {} }
        )
      ).toThrow(/not documented/);
    });
  });
});
