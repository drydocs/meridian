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
import {
  VaultListResponseSchema,
  VaultDetailResponseSchema,
  PositionsResponseSchema,
  PositionHistoryResponseSchema,
  KeeperHealthResponseSchema,
  VaultStateResponseSchema,
  AdminHistoryResponseSchema,
  SimulatedTransactionResponseSchema,
  TrustlineTransactionResponseSchema,
  QuoteResponseSchema,
  SubmitResponseSchema,
  PublicConfigResponseSchema,
  HealthResponseSchema,
  AdminChallengeResponseSchema,
  AdminVerifyResponseSchema,
} from "@meridian/shared";
import { z } from "zod";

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

  describe("Zod schema required keys match openapi.yaml", () => {
    /**
     * Extract required keys from a Zod object schema.
     * Handles nested objects, arrays, and optional/nullable fields.
     */
    function getZodRequiredKeys(schema: z.ZodSchema): string[] {
      const shape = schema instanceof z.ZodObject ? schema.shape : {};
      return Object.entries(shape)
        .filter(([, value]) => {
          // A field is required if it's not optional. Nullable fields stay
          // required: OpenAPI lists them in `required` with `type: [..., "null"]`.
          if (value instanceof z.ZodOptional) return false;
          // Check if the inner type of a nullable is optional
          if (value instanceof z.ZodNullable) {
            const inner = value.unwrap();
            if (inner instanceof z.ZodOptional) return false;
          }
          return true;
        })
        .map(([key]) => key);
    }

    /**
     * Extract required keys from an OpenAPI schema component.
     * Resolves $ref and handles oneOf/allOf.
     */
    function getOpenApiRequiredKeys(
      spec: JsonObject,
      schemaRef: string
    ): string[] {
      const schema = resolveRef(spec, schemaRef) as JsonObject;
      if (!schema || typeof schema !== "object") return [];

      // Handle oneOf - collect required keys from all branches
      if (Array.isArray(schema.oneOf)) {
        const allRequired = new Set<string>();
        for (const branch of schema.oneOf) {
          const resolved = resolveRef(
            spec,
            (branch as JsonObject).$ref as string
          ) as JsonObject;
          if (Array.isArray(resolved.required)) {
            for (const key of resolved.required) allRequired.add(key);
          }
        }
        return [...allRequired].sort();
      }

      // Handle direct schema
      if (Array.isArray(schema.required)) {
        return [...schema.required].sort();
      }

      return [];
    }

    interface SchemaMapping {
      name: string;
      zodSchema: z.ZodSchema;
      openApiRef: string;
      // Some schemas have optional fields that are conditionally required
      // based on query parameters. These are allowed to differ.
      allowedMissing?: string[];
    }

    const schemaMappings: SchemaMapping[] = [
      {
        name: "VaultListResponse",
        zodSchema: VaultListResponseSchema,
        openApiRef: "#/components/schemas/VaultListResponse",
      },
      {
        name: "VaultDetailResponse",
        zodSchema: VaultDetailResponseSchema,
        openApiRef: "#/components/schemas/Vault",
      },
      {
        name: "PositionsResponse",
        zodSchema: PositionsResponseSchema,
        openApiRef: "#/components/schemas/PositionsResponse",
      },
      {
        name: "PositionHistoryResponse",
        zodSchema: PositionHistoryResponseSchema,
        openApiRef: "#/components/schemas/PositionHistoryResponse",
      },
      {
        name: "KeeperHealthResponse",
        zodSchema: KeeperHealthResponseSchema,
        openApiRef: "#/components/schemas/KeeperHealthResponse",
      },
      {
        name: "VaultStateResponse",
        zodSchema: VaultStateResponseSchema,
        openApiRef: "#/components/schemas/VaultStateResponse",
      },
      {
        name: "AdminHistoryResponse",
        zodSchema: AdminHistoryResponseSchema,
        openApiRef: "#/components/schemas/AdminHistoryResponse",
      },
      {
        name: "SimulatedTransactionResponse",
        zodSchema: SimulatedTransactionResponseSchema,
        openApiRef: "#/components/schemas/SimulatedTransactionResponse",
      },
      {
        name: "TrustlineTransactionResponse",
        zodSchema: TrustlineTransactionResponseSchema,
        openApiRef: "#/components/schemas/TrustlineTransactionResponse",
      },
      {
        name: "QuoteResponse",
        zodSchema: QuoteResponseSchema,
        openApiRef: "#/components/schemas/QuoteResponse",
      },
      {
        name: "SubmitResponse",
        zodSchema: SubmitResponseSchema,
        openApiRef: "#/components/schemas/SubmitResponse",
      },
      {
        name: "PublicConfigResponse",
        zodSchema: PublicConfigResponseSchema,
        openApiRef: "#/components/schemas/PublicConfigResponse",
      },
      {
        name: "HealthResponse",
        zodSchema: HealthResponseSchema,
        openApiRef: "#/components/schemas/HealthResponse",
      },
      {
        name: "AdminChallengeResponse",
        zodSchema: AdminChallengeResponseSchema,
        openApiRef: "#/components/schemas/AdminChallengeResponse",
      },
      {
        name: "AdminVerifyResponse",
        zodSchema: AdminVerifyResponseSchema,
        openApiRef: "#/components/schemas/AdminVerifyResponse",
      },
    ];

    for (const mapping of schemaMappings) {
      it(`${mapping.name}: required keys match openapi.yaml`, () => {
        const zodKeys = getZodRequiredKeys(mapping.zodSchema).sort();
        const openApiKeys = getOpenApiRequiredKeys(
          spec,
          mapping.openApiRef
        ).sort();

        // Filter out allowed missing keys (conditionally required fields)
        const filteredOpenApiKeys = openApiKeys.filter(
          (key) => !mapping.allowedMissing?.includes(key)
        );
        const filteredZodKeys = zodKeys.filter(
          (key) => !mapping.allowedMissing?.includes(key)
        );

        expect(filteredZodKeys).toEqual(filteredOpenApiKeys);
      });
    }
  });
});
