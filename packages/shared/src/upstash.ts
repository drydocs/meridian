import { UpstreamDeadlineError, withRaceTimeout } from "./utils";

export const DEFAULT_UPSTASH_TIMEOUT_MS = 5_000;

export interface UpstashConfig {
  url: string;
  token: string;
}

export interface UpstashCommandOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Resolves Upstash Redis REST credentials from environment variables,
 * supporting both the standard `UPSTASH_REDIS_REST_*` names and the
 * Vercel Marketplace integration `UPSTASH_REDIS_REST_KV_REST_API_*` names.
 * Trims whitespace and strips trailing slashes from the URL.
 */
export function resolveUpstashConfig(
  env: Record<string, string | undefined> = process.env
): UpstashConfig | null {
  const rawUrl = (
    env.UPSTASH_REDIS_REST_URL ?? env.UPSTASH_REDIS_REST_KV_REST_API_URL
  )?.trim();
  const token = (
    env.UPSTASH_REDIS_REST_TOKEN ?? env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN
  )?.trim();
  const url = rawUrl?.replace(/\/+$/, "");
  if (!url || !token) return null;
  return { url, token };
}

/**
 * Reports whether the current process is running in a deployed environment
 * (Vercel preview/production, explicit `DEPLOYMENT_ENV`, or `NODE_ENV=production`).
 */
export function isDeployedEnvironment(
  env: Record<string, string | undefined> = process.env
): boolean {
  return Boolean(
    env.VERCEL_ENV?.trim() ||
    env.DEPLOYMENT_ENV?.trim() ||
    env.NODE_ENV === "production"
  );
}

function redactSecrets(message: string, config: UpstashConfig): string {
  let sanitized = message;
  if (config.token) {
    sanitized = sanitized.split(config.token).join("[REDACTED]");
  }
  if (config.url) {
    sanitized = sanitized.split(config.url).join("[REDACTED_URL]");
  }
  return sanitized;
}

/**
 * Executes a single Redis command against the Upstash REST API with a bounded
 * timeout (`AbortSignal.timeout` + `withRaceTimeout`). Throws an Error carrying
 * the HTTP status or Redis error text and never leaks the URL or token.
 */
export async function upstashCommand<T = unknown>(
  config: UpstashConfig,
  args: readonly unknown[],
  options: UpstashCommandOptions = {}
): Promise<T> {
  const url = config.url.trim().replace(/\/+$/, "");
  const token = config.token.trim();
  const normalized: UpstashConfig = { url, token };
  const timeoutMs = options.timeoutMs ?? DEFAULT_UPSTASH_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const signal =
    typeof AbortSignal !== "undefined" &&
    typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(timeoutMs)
      : undefined;

  let response: Response;
  try {
    response = await withRaceTimeout(
      () =>
        fetchImpl(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(args),
          ...(signal ? { signal } : {}),
        }),
      timeoutMs,
      "Upstash Redis"
    );
  } catch (err) {
    // A deadline error carries only the label and budget, so the typed error is kept.
    if (err instanceof UpstreamDeadlineError) throw err;
    const raw = err instanceof Error ? err.message : String(err);
    // eslint-disable-next-line preserve-caught-error -- omit raw cause so credentials cannot leak via err.cause
    throw new Error(redactSecrets(raw, normalized));
  }

  if (!response.ok) {
    throw new Error(
      `Upstash Redis request failed with HTTP ${response.status}`
    );
  }

  const body = (await response.json()) as {
    result?: T;
    error?: unknown;
  };
  if (typeof body?.error === "string" && body.error.length > 0) {
    throw new Error(
      `Upstash Redis error: ${redactSecrets(body.error, normalized)}`
    );
  }
  return body?.result as T;
}

/**
 * Low-level Upstash REST request helper for path-segment endpoints (used by
 * legacy callers such as `rate-sources.ts`), sharing the same Bearer header,
 * timeout, and secret-redaction guarantees as {@link upstashCommand}.
 */
export async function upstashRestRequest(
  config: UpstashConfig,
  path: string,
  options: UpstashCommandOptions & { method?: "GET" | "POST" } = {}
): Promise<Response> {
  const url = config.url.trim().replace(/\/+$/, "");
  const token = config.token.trim();
  const normalized: UpstashConfig = { url, token };
  const timeoutMs = options.timeoutMs ?? DEFAULT_UPSTASH_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const signal =
    typeof AbortSignal !== "undefined" &&
    typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(timeoutMs)
      : undefined;

  try {
    return await withRaceTimeout(
      () =>
        fetchImpl(`${url}${path}`, {
          ...(options.method ? { method: options.method } : {}),
          headers: { Authorization: `Bearer ${token}` },
          ...(signal ? { signal } : {}),
        }),
      timeoutMs,
      "Upstash Redis"
    );
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    // eslint-disable-next-line preserve-caught-error -- omit raw cause so credentials cannot leak via err.cause
    throw new Error(redactSecrets(raw, normalized));
  }
}
