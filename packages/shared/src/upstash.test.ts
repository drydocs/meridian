import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isDeployedEnvironment,
  resolveUpstashConfig,
  upstashCommand,
  upstashRestRequest,
} from "./upstash";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../..");

function collectTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (
      entry === "node_modules" ||
      entry === "dist" ||
      entry === "coverage" ||
      entry === "generated"
    ) {
      continue;
    }
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectTsFiles(full, out);
    } else if (
      (entry.endsWith(".ts") || entry.endsWith(".tsx")) &&
      !entry.endsWith(".test.ts") &&
      !entry.endsWith(".test.tsx")
    ) {
      out.push(full);
    }
  }
  return out;
}

describe("resolveUpstashConfig", () => {
  it("resolves primary UPSTASH_REDIS_REST_* credentials with trimming and slash stripping", () => {
    expect(
      resolveUpstashConfig({
        UPSTASH_REDIS_REST_URL: "  https://redis.upstash.io///  ",
        UPSTASH_REDIS_REST_TOKEN: "  secret-token  ",
      })
    ).toEqual({
      url: "https://redis.upstash.io",
      token: "secret-token",
    });
  });

  it("falls back to Vercel Marketplace UPSTASH_REDIS_REST_KV_REST_API_* names", () => {
    expect(
      resolveUpstashConfig({
        UPSTASH_REDIS_REST_KV_REST_API_URL: "https://kv.upstash.io/",
        UPSTASH_REDIS_REST_KV_REST_API_TOKEN: "kv-token",
      })
    ).toEqual({
      url: "https://kv.upstash.io",
      token: "kv-token",
    });
  });

  it("returns null when either URL or token is missing or blank", () => {
    expect(resolveUpstashConfig({})).toBeNull();
    expect(
      resolveUpstashConfig({
        UPSTASH_REDIS_REST_URL: "https://redis.upstash.io",
        UPSTASH_REDIS_REST_TOKEN: "   ",
      })
    ).toBeNull();
  });

  it("does not fall back when unprefixed credentials are explicitly blank", () => {
    expect(
      resolveUpstashConfig({
        UPSTASH_REDIS_REST_URL: "  ",
        UPSTASH_REDIS_REST_TOKEN: "  ",
        UPSTASH_REDIS_REST_KV_REST_API_URL: "https://kv.upstash.io",
        UPSTASH_REDIS_REST_KV_REST_API_TOKEN: "kv-token",
      })
    ).toBeNull();
  });
});

describe("isDeployedEnvironment", () => {
  it("returns true for VERCEL_ENV, DEPLOYMENT_ENV, or NODE_ENV=production", () => {
    expect(isDeployedEnvironment({ VERCEL_ENV: "preview" })).toBe(true);
    expect(isDeployedEnvironment({ DEPLOYMENT_ENV: "staging" })).toBe(true);
    expect(isDeployedEnvironment({ NODE_ENV: "production" })).toBe(true);
    expect(isDeployedEnvironment({ NODE_ENV: "development" })).toBe(false);
    expect(isDeployedEnvironment({})).toBe(false);
  });
});

describe("upstashCommand", () => {
  const config = {
    url: "https://secret-host.upstash.io/",
    token: "super-secret-upstash-token-999",
  };

  it("sends POST with Bearer header and JSON command array and returns result", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ result: "PONG" }), { status: 200 })
    ) as unknown as typeof fetch;

    const result = await upstashCommand<string>(config, ["PING"], {
      fetchImpl,
    });

    expect(result).toBe("PONG");
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://secret-host.upstash.io",
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: "Bearer super-secret-upstash-token-999",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(["PING"]),
      })
    );
  });

  it("throws on non-OK HTTP status without leaking URL or token", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("Unauthorized", { status: 401 })
    ) as unknown as typeof fetch;

    await expect(
      upstashCommand(config, ["PING"], { fetchImpl })
    ).rejects.toThrow("Upstash Redis request failed with HTTP 401");

    try {
      await upstashCommand(config, ["PING"], { fetchImpl });
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).not.toContain(config.token);
      expect(msg).not.toContain("secret-host.upstash.io");
    }
  });

  it("throws on Redis error payload and redacts any leaked credentials", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: `ERR auth failed for ${config.token} at https://secret-host.upstash.io`,
          }),
          { status: 200 }
        )
    ) as unknown as typeof fetch;

    try {
      await upstashCommand(config, ["GET", "k"], { fetchImpl });
      expect.unreachable("should have thrown");
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).toContain("Upstash Redis error:");
      expect(msg).not.toContain(config.token);
      expect(msg).not.toContain("secret-host.upstash.io");
    }
  });

  it("times out when fetchImpl never resolves", async () => {
    const fetchImpl = vi.fn(
      () => new Promise<Response>(() => {})
    ) as unknown as typeof fetch;

    await expect(
      upstashCommand(config, ["PING"], { timeoutMs: 25, fetchImpl })
    ).rejects.toThrow(/timed out/i);
  });

  it("keeps the typed deadline error when the request times out", async () => {
    const fetchImpl = vi.fn(
      () => new Promise<Response>(() => undefined)
    ) as unknown as typeof fetch;

    await expect(
      upstashCommand(config, ["PING"], { timeoutMs: 25, fetchImpl })
    ).rejects.toMatchObject({ code: "UPSTREAM_DEADLINE_EXCEEDED" });
  });

  it("redacts URL and token if fetchImpl rejects with them in the error message", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error(
        `connect ECONNREFUSED https://secret-host.upstash.io token=${config.token}`
      );
    }) as unknown as typeof fetch;

    try {
      await upstashCommand(config, ["PING"], { fetchImpl });
      expect.unreachable("should have thrown");
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).not.toContain(config.token);
      expect(msg).not.toContain("secret-host.upstash.io");
    }
  });
});

describe("upstashCommand edge cases", () => {
  const config = {
    url: " https://secret-host.upstash.io/ ",
    token: " super-secret-upstash-token-999 ",
  };

  it("redacts credentials from a non-Error rejection", async () => {
    const fetchImpl = vi.fn(async () => {
      throw "refused https://secret-host.upstash.io super-secret-upstash-token-999";
    }) as unknown as typeof fetch;

    await expect(
      upstashCommand(config, ["PING"], { fetchImpl })
    ).rejects.toThrow("refused [REDACTED_URL] [REDACTED]");
  });

  it("returns undefined when the response body has no result", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({}), { status: 200 })
    ) as unknown as typeof fetch;

    await expect(
      upstashCommand(config, ["GET", "k"], { fetchImpl })
    ).resolves.toBeUndefined();
  });

  it("returns undefined when the response body is null", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("null", { status: 200 })
    ) as unknown as typeof fetch;

    await expect(
      upstashCommand(config, ["GET", "k"], { fetchImpl })
    ).resolves.toBeUndefined();
  });

  it("ignores an empty error string", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "", result: 1 }), { status: 200 })
    ) as unknown as typeof fetch;

    await expect(
      upstashCommand<number>(config, ["GET", "k"], { fetchImpl })
    ).resolves.toBe(1);
  });
});

describe("upstashRestRequest", () => {
  const config = {
    url: " https://secret-host.upstash.io/ ",
    token: " super-secret-upstash-token-999 ",
  };

  it("sends a Bearer header to the joined path and passes the method through", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("ok", { status: 200 })
    ) as unknown as typeof fetch;

    const res = await upstashRestRequest(config, "/get/key", {
      method: "POST",
      fetchImpl,
    });

    expect(res.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://secret-host.upstash.io/get/key",
      expect.objectContaining({
        method: "POST",
        headers: { Authorization: "Bearer super-secret-upstash-token-999" },
      })
    );
  });

  it("omits the method when none is given", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("ok", { status: 200 })
    ) as unknown as typeof fetch;

    await upstashRestRequest(config, "/get/key", { fetchImpl });

    const init = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0]![1] as RequestInit;
    expect(init.method).toBeUndefined();
  });

  it("redacts credentials from a rejected Error", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error(
        "connect ECONNREFUSED https://secret-host.upstash.io super-secret-upstash-token-999"
      );
    }) as unknown as typeof fetch;

    await expect(
      upstashRestRequest(config, "/get/key", { fetchImpl })
    ).rejects.toThrow("connect ECONNREFUSED [REDACTED_URL] [REDACTED]");
  });

  it("redacts credentials from a non-Error rejection", async () => {
    const fetchImpl = vi.fn(async () => {
      throw "boom super-secret-upstash-token-999";
    }) as unknown as typeof fetch;

    await expect(
      upstashRestRequest(config, "/get/key", { fetchImpl })
    ).rejects.toThrow("boom [REDACTED]");
  });

  it("times out when fetchImpl never resolves", async () => {
    const fetchImpl = vi.fn(
      () => new Promise<Response>(() => undefined)
    ) as unknown as typeof fetch;

    await expect(
      upstashRestRequest(config, "/get/key", { timeoutMs: 25, fetchImpl })
    ).rejects.toThrow(/timed out/i);
  });
});

describe("upstash defaults", () => {
  const config = { url: "https://host.upstash.io", token: "tok" };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses global fetch and the default timeout when no options are given", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ result: "PONG" }))
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(upstashCommand(config, ["PING"])).resolves.toBe("PONG");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await expect(upstashRestRequest(config, "/ping")).resolves.toBeInstanceOf(
      Response
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("omits the abort signal when AbortSignal.timeout is unavailable", async () => {
    vi.stubGlobal("AbortSignal", {});
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ result: 1 }))
    ) as unknown as typeof fetch;

    await upstashCommand(config, ["PING"], { fetchImpl });
    await upstashRestRequest(config, "/ping", { fetchImpl });

    for (const call of (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock
      .calls) {
      expect((call[1] as RequestInit).signal).toBeUndefined();
    }
  });

  it("passes the message through unchanged when the config has no token or url", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("plain failure");
    }) as unknown as typeof fetch;
    const empty = { url: "", token: "" };

    await expect(
      upstashCommand(empty, ["PING"], { fetchImpl })
    ).rejects.toThrow("plain failure");
    await expect(
      upstashRestRequest(empty, "/ping", { fetchImpl })
    ).rejects.toThrow("plain failure");
  });
});

describe("single Upstash REST client invariant", () => {
  it("no source file outside packages/shared/src/upstash.ts builds an Upstash Authorization: Bearer header", () => {
    const roots = [
      join(REPO_ROOT, "packages"),
      join(REPO_ROOT, "api"),
      join(REPO_ROOT, "apps"),
    ];
    const violations: string[] = [];

    for (const root of roots) {
      for (const file of collectTsFiles(root)) {
        const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
        if (rel === "packages/shared/src/upstash.ts") continue;
        const content = readFileSync(file, "utf8");
        const mentionsUpstash =
          /upstash/i.test(content) || /redisCommand/i.test(content);
        const buildsBearer = /Authorization['"]?\s*:\s*`Bearer\s+\$\{/i.test(
          content
        );
        if (mentionsUpstash && buildsBearer) {
          violations.push(rel);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
