#!/usr/bin/env tsx
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_TIMEOUT_MS = 10_000;

export type CheckName =
  | "web-html"
  | "web-assets"
  | "api-health-ready"
  | "api-vaults"
  | "api-keepers-health"
  | "api-tx-deposit";

export interface CheckResult {
  name: CheckName;
  ok: boolean;
  durationMs: number;
  error?: string;
}

export interface SyntheticCheckReport {
  ok: boolean;
  results: CheckResult[];
  failedChecks: CheckName[];
}

export interface SyntheticCheckOptions {
  webUrl: string;
  apiBaseUrl: string;
  walletAddress?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export interface CliArgs {
  webUrl?: string;
  apiBaseUrl?: string;
  walletAddress?: string;
  timeoutMs: number;
  help: boolean;
}

export function parseArgs(argv: string[]): CliArgs {
  let webUrl: string | undefined;
  let apiBaseUrl: string | undefined;
  let walletAddress: string | undefined;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--web-url") {
      const value = argv[i + 1];
      if (!value) {
        throw new Error("Missing value for --web-url");
      }
      webUrl = value;
      i += 1;
    } else if (arg.startsWith("--web-url=")) {
      webUrl = arg.slice("--web-url=".length);
    } else if (arg === "--api-base-url") {
      const value = argv[i + 1];
      if (!value) {
        throw new Error("Missing value for --api-base-url");
      }
      apiBaseUrl = value;
      i += 1;
    } else if (arg.startsWith("--api-base-url=")) {
      apiBaseUrl = arg.slice("--api-base-url=".length);
    } else if (arg === "--wallet-address") {
      const value = argv[i + 1];
      if (!value) {
        throw new Error("Missing value for --wallet-address");
      }
      walletAddress = value;
      i += 1;
    } else if (arg.startsWith("--wallet-address=")) {
      walletAddress = arg.slice("--wallet-address=".length);
    } else if (arg === "--timeout-ms") {
      const raw = argv[i + 1];
      const parsed = Number(raw);
      if (!raw || !Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid --timeout-ms value "${raw ?? ""}"`);
      }
      timeoutMs = parsed;
      i += 1;
    } else if (arg.startsWith("--timeout-ms=")) {
      const raw = arg.slice("--timeout-ms=".length);
      const parsed = Number(raw);
      if (!raw || !Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid --timeout-ms value "${raw}"`);
      }
      timeoutMs = parsed;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { webUrl, apiBaseUrl, walletAddress, timeoutMs, help };
}

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

export function extractAssetUrls(html: string, baseUrl: string): string[] {
  const urls = new Set<string>();

  const scriptTagRegex = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptTagRegex.exec(html)) !== null) {
    const src = match[1]?.trim();
    if (src) {
      urls.add(new URL(src, baseUrl).toString());
    }
  }

  const linkTagRegex = /<link\b[^>]*>/gi;
  while ((match = linkTagRegex.exec(html)) !== null) {
    const tag = match[0];
    const relMatch = /\brel=["']([^"']+)["']/i.exec(tag);
    const relValues = (relMatch?.[1] ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (!relValues.includes("stylesheet")) {
      continue;
    }
    const hrefMatch = /\bhref=["']([^"']+)["']/i.exec(tag);
    const href = hrefMatch?.[1]?.trim();
    if (href) {
      urls.add(new URL(href, baseUrl).toString());
    }
  }

  return Array.from(urls);
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function runTimedCheck(
  name: CheckName,
  now: () => number,
  fn: () => Promise<void>
): Promise<CheckResult> {
  const start = now();
  try {
    await fn();
    return {
      name,
      ok: true,
      durationMs: Math.max(0, Math.round(now() - start)),
    };
  } catch (err) {
    return {
      name,
      ok: false,
      durationMs: Math.max(0, Math.round(now() - start)),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

interface VaultRecord {
  id?: unknown;
  apy?: unknown;
  tvl?: unknown;
}

export async function runSyntheticChecks(
  options: SyntheticCheckOptions
): Promise<SyntheticCheckReport> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now ?? (() => performance.now());
  const webUrl = options.webUrl;
  const apiBaseUrl = normalizeBaseUrl(options.apiBaseUrl);
  const walletAddress = options.walletAddress;

  const results: CheckResult[] = [];
  let htmlBody: string | undefined;
  let firstVaultId: string | undefined;

  // 1. Web URL answers 200 with an HTML body containing id="root"
  results.push(
    await runTimedCheck("web-html", now, async () => {
      const res = await fetchWithTimeout(
        fetchImpl,
        webUrl,
        { method: "GET" },
        timeoutMs
      );
      if (res.status !== 200) {
        throw new Error(`Expected status 200, got ${res.status}`);
      }
      const body = await res.text();
      if (!/id=["']root["']/.test(body)) {
        throw new Error('HTML body is missing id="root"');
      }
      htmlBody = body;
    })
  );

  // 2. Script and stylesheet assets referenced by that HTML each answer 200
  results.push(
    await runTimedCheck("web-assets", now, async () => {
      if (htmlBody === undefined) {
        throw new Error("Skipped because web-html check failed");
      }
      const assetUrls = extractAssetUrls(htmlBody, webUrl);
      if (assetUrls.length === 0) {
        throw new Error("No script or stylesheet assets found in HTML");
      }
      for (const assetUrl of assetUrls) {
        const res = await fetchWithTimeout(
          fetchImpl,
          assetUrl,
          { method: "GET" },
          timeoutMs
        );
        if (res.status !== 200) {
          throw new Error(
            `Asset ${assetUrl} returned status ${res.status} (expected 200)`
          );
        }
      }
    })
  );

  // 3. GET /api/v1/health/ready answers 200
  results.push(
    await runTimedCheck("api-health-ready", now, async () => {
      const res = await fetchWithTimeout(
        fetchImpl,
        `${apiBaseUrl}/api/v1/health/ready`,
        { method: "GET" },
        timeoutMs
      );
      if (res.status !== 200) {
        throw new Error(`Expected status 200, got ${res.status}`);
      }
    })
  );

  // 4. GET /api/v1/vaults answers 200 with at least one vault with finite apy & non-negative tvl
  results.push(
    await runTimedCheck("api-vaults", now, async () => {
      const res = await fetchWithTimeout(
        fetchImpl,
        `${apiBaseUrl}/api/v1/vaults`,
        { method: "GET" },
        timeoutMs
      );
      if (res.status !== 200) {
        throw new Error(`Expected status 200, got ${res.status}`);
      }
      const data = (await res.json()) as { vaults?: unknown };
      if (!Array.isArray(data?.vaults) || data.vaults.length === 0) {
        throw new Error("Vault list is empty");
      }
      const validVault = (data.vaults as VaultRecord[]).find(
        (v) =>
          typeof v?.id === "string" &&
          v.id.length > 0 &&
          typeof v?.apy === "number" &&
          Number.isFinite(v.apy) &&
          typeof v?.tvl === "number" &&
          Number.isFinite(v.tvl) &&
          v.tvl >= 0
      );
      if (!validVault) {
        throw new Error(
          "No vault with finite numeric apy and non-negative numeric tvl"
        );
      }
      firstVaultId = validVault.id as string;
    })
  );

  // 5. GET /api/v1/keepers/health answers 200
  results.push(
    await runTimedCheck("api-keepers-health", now, async () => {
      const res = await fetchWithTimeout(
        fetchImpl,
        `${apiBaseUrl}/api/v1/keepers/health`,
        { method: "GET" },
        timeoutMs
      );
      if (res.status !== 200) {
        throw new Error(`Expected status 200, got ${res.status}`);
      }
    })
  );

  // 6. POST /api/v1/tx/deposit returns 200 with an unsigned XDR string (never signs or submits)
  results.push(
    await runTimedCheck("api-tx-deposit", now, async () => {
      if (!firstVaultId) {
        throw new Error("Skipped because api-vaults did not yield a vaultId");
      }
      if (!walletAddress) {
        throw new Error("Missing SYNTHETIC_PUBLIC_KEY wallet address");
      }
      const res = await fetchWithTimeout(
        fetchImpl,
        `${apiBaseUrl}/api/v1/tx/deposit`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            walletAddress,
            vaultId: firstVaultId,
            amount: "1",
            riskAcknowledged: true,
          }),
        },
        timeoutMs
      );
      if (res.status !== 200) {
        throw new Error(`Expected status 200, got ${res.status}`);
      }
      const data = (await res.json()) as { xdr?: unknown };
      if (typeof data?.xdr !== "string" || data.xdr.trim().length === 0) {
        throw new Error("Response is missing a non-empty xdr string");
      }
    })
  );

  const failedChecks = results.filter((r) => !r.ok).map((r) => r.name);
  return {
    ok: failedChecks.length === 0,
    results,
    failedChecks,
  };
}

export function formatCheckLine(result: CheckResult): string {
  const status = result.ok ? "PASS" : "FAIL";
  const detail = result.error ? ` - ${result.error}` : "";
  return `[${status}] ${result.name} (${result.durationMs}ms)${detail}`;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Usage: pnpm tsx scripts/synthetic-check.ts --web-url <url> --api-base-url <url> [--wallet-address <key>] [--timeout-ms <ms>]"
    );
    return;
  }

  if (!args.webUrl) {
    throw new Error("Missing required argument: --web-url");
  }
  if (!args.apiBaseUrl) {
    throw new Error("Missing required argument: --api-base-url");
  }

  const walletAddress =
    args.walletAddress ?? process.env.SYNTHETIC_PUBLIC_KEY ?? undefined;

  const report = await runSyntheticChecks({
    webUrl: args.webUrl,
    apiBaseUrl: args.apiBaseUrl,
    walletAddress,
    timeoutMs: args.timeoutMs,
  });

  for (const result of report.results) {
    console.log(formatCheckLine(result));
  }

  if (!report.ok) {
    console.error(`Failed checks: ${report.failedChecks.join(", ")}`);
    process.exitCode = 1;
  }
}

const isDirectRun =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((err) => {
    console.error(
      "[synthetic-check] failed:",
      err instanceof Error ? err.message : String(err)
    );
    process.exitCode = 1;
  });
}
