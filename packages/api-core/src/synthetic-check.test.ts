import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, vi } from "vitest";
import {
  extractAssetUrls,
  formatCheckLine,
  parseArgs,
  runSyntheticChecks,
} from "../../../scripts/synthetic-check";

const WEB_URL = "https://app.example.com";
const API_BASE_URL = "https://api.example.com";
const WALLET_ADDRESS =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

const HEALTHY_HTML = `<!doctype html>
<html>
  <head>
    <link rel="stylesheet" href="/assets/index.css" />
    <link href="https://cdn.example.com/fonts.css" rel="stylesheet" />
    <link rel="icon" href="/favicon.ico" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/assets/index.js"></script>
  </body>
</html>`;

interface MockOverrides {
  webStatus?: number;
  webHtml?: string;
  assetStatus?: Record<string, number>;
  healthStatus?: number;
  vaultsStatus?: number;
  vaultsBody?: unknown;
  keepersStatus?: number;
  depositStatus?: number;
  depositBody?: unknown;
}

function createStubFetch(overrides: MockOverrides = {}) {
  const calls: Array<{ url: string; method: string; body?: string }> = [];

  const fetchImpl = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({
        url,
        method,
        body: typeof init?.body === "string" ? init.body : undefined,
      });

      if (url === WEB_URL) {
        return new Response(overrides.webHtml ?? HEALTHY_HTML, {
          status: overrides.webStatus ?? 200,
          headers: { "Content-Type": "text/html" },
        });
      }

      if (
        url === `${WEB_URL}/assets/index.js` ||
        url === `${WEB_URL}/assets/index.css` ||
        url === "https://cdn.example.com/fonts.css"
      ) {
        const status = overrides.assetStatus?.[url] ?? 200;
        return new Response("asset-body", { status });
      }

      if (url === `${API_BASE_URL}/api/v1/health/ready`) {
        return new Response(JSON.stringify({ status: "ok" }), {
          status: overrides.healthStatus ?? 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url === `${API_BASE_URL}/api/v1/vaults`) {
        const body = overrides.vaultsBody ?? {
          vaults: [{ id: "vault-1", apy: 5.25, tvl: 100000 }],
        };
        return new Response(JSON.stringify(body), {
          status: overrides.vaultsStatus ?? 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url === `${API_BASE_URL}/api/v1/keepers/health`) {
        return new Response(JSON.stringify({ ok: true }), {
          status: overrides.keepersStatus ?? 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url === `${API_BASE_URL}/api/v1/tx/deposit`) {
        const body = overrides.depositBody ?? { xdr: "AAAAAgAAAABUNSIGNEDXDR==" };
        return new Response(JSON.stringify(body), {
          status: overrides.depositStatus ?? 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      return new Response("Not Found", { status: 404 });
    }
  ) as unknown as typeof fetch;

  return { fetchImpl, calls };
}

describe("synthetic-check", () => {
  it("runs all checks in order and succeeds against a healthy deployment", async () => {
    const { fetchImpl, calls } = createStubFetch();
    const report = await runSyntheticChecks({
      webUrl: WEB_URL,
      apiBaseUrl: `${API_BASE_URL}/`,
      walletAddress: WALLET_ADDRESS,
      fetchImpl,
    });

    expect(report.ok).toBe(true);
    expect(report.failedChecks).toEqual([]);
    expect(report.results.map((r) => r.name)).toEqual([
      "web-html",
      "web-assets",
      "api-health-ready",
      "api-vaults",
      "api-keepers-health",
      "api-tx-deposit",
    ]);

    for (const result of report.results) {
      expect(result.ok).toBe(true);
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
      expect(formatCheckLine(result)).toMatch(/^\[PASS\] /);
    }

    const depositCall = calls.find(
      (c) => c.url === `${API_BASE_URL}/api/v1/tx/deposit`
    );
    expect(depositCall?.method).toBe("POST");
    expect(JSON.parse(depositCall?.body ?? "{}")).toEqual({
      walletAddress: WALLET_ADDRESS,
      vaultId: "vault-1",
      amount: "1",
      riskAcknowledged: true,
    });

    // Never calls /api/v1/tx/submit
    expect(calls.some((c) => c.url.includes("/tx/submit"))).toBe(false);
  });

  it("fails web-html and web-assets on non-200 web status", async () => {
    const { fetchImpl } = createStubFetch({ webStatus: 503 });
    const report = await runSyntheticChecks({
      webUrl: WEB_URL,
      apiBaseUrl: API_BASE_URL,
      walletAddress: WALLET_ADDRESS,
      fetchImpl,
    });

    expect(report.ok).toBe(false);
    expect(report.failedChecks).toEqual(["web-html", "web-assets"]);
  });

  it('fails web-html when id="root" is missing', async () => {
    const { fetchImpl } = createStubFetch({
      webHtml: "<html><body><div id='app'></div></body></html>",
    });
    const report = await runSyntheticChecks({
      webUrl: WEB_URL,
      apiBaseUrl: API_BASE_URL,
      walletAddress: WALLET_ADDRESS,
      fetchImpl,
    });

    expect(report.ok).toBe(false);
    expect(report.failedChecks).toContain("web-html");
  });

  it("fails web-assets when a referenced asset returns 404", async () => {
    const { fetchImpl } = createStubFetch({
      assetStatus: { [`${WEB_URL}/assets/index.js`]: 404 },
    });
    const report = await runSyntheticChecks({
      webUrl: WEB_URL,
      apiBaseUrl: API_BASE_URL,
      walletAddress: WALLET_ADDRESS,
      fetchImpl,
    });

    expect(report.ok).toBe(false);
    expect(report.failedChecks).toEqual(["web-assets"]);
  });

  it("fails api-health-ready on non-200 status", async () => {
    const { fetchImpl } = createStubFetch({ healthStatus: 500 });
    const report = await runSyntheticChecks({
      webUrl: WEB_URL,
      apiBaseUrl: API_BASE_URL,
      walletAddress: WALLET_ADDRESS,
      fetchImpl,
    });

    expect(report.ok).toBe(false);
    expect(report.failedChecks).toEqual(["api-health-ready"]);
  });

  it("fails api-vaults when the vault list is empty", async () => {
    const { fetchImpl } = createStubFetch({ vaultsBody: { vaults: [] } });
    const report = await runSyntheticChecks({
      webUrl: WEB_URL,
      apiBaseUrl: API_BASE_URL,
      walletAddress: WALLET_ADDRESS,
      fetchImpl,
    });

    expect(report.ok).toBe(false);
    expect(report.failedChecks).toEqual(["api-vaults", "api-tx-deposit"]);
  });

  it("fails api-vaults when APY is non-finite or TVL is negative", async () => {
    const { fetchImpl } = createStubFetch({
      vaultsBody: {
        vaults: [
          { id: "vault-1", apy: null, tvl: 100 },
          { id: "vault-2", apy: 4.5, tvl: -1 },
        ],
      },
    });
    const report = await runSyntheticChecks({
      webUrl: WEB_URL,
      apiBaseUrl: API_BASE_URL,
      walletAddress: WALLET_ADDRESS,
      fetchImpl,
    });

    expect(report.ok).toBe(false);
    expect(report.failedChecks).toEqual(["api-vaults", "api-tx-deposit"]);
  });

  it("fails api-keepers-health on non-200 status", async () => {
    const { fetchImpl } = createStubFetch({ keepersStatus: 503 });
    const report = await runSyntheticChecks({
      webUrl: WEB_URL,
      apiBaseUrl: API_BASE_URL,
      walletAddress: WALLET_ADDRESS,
      fetchImpl,
    });

    expect(report.ok).toBe(false);
    expect(report.failedChecks).toEqual(["api-keepers-health"]);
  });

  it("fails api-tx-deposit when XDR is missing", async () => {
    const { fetchImpl } = createStubFetch({ depositBody: { fee: "100" } });
    const report = await runSyntheticChecks({
      webUrl: WEB_URL,
      apiBaseUrl: API_BASE_URL,
      walletAddress: WALLET_ADDRESS,
      fetchImpl,
    });

    expect(report.ok).toBe(false);
    expect(report.failedChecks).toEqual(["api-tx-deposit"]);
  });

  it("imports no signing or transaction submission helpers", () => {
    const scriptPath = resolve(
      __dirname,
      "../../../scripts/synthetic-check.ts"
    );
    const source = readFileSync(scriptPath, "utf8");

    expect(source).not.toMatch(/@stellar\/stellar-sdk/);
    expect(source).not.toMatch(/@meridian\/stellar-sdk-helpers/);
    expect(source).not.toMatch(/\bKeypair\b/);
    expect(source).not.toMatch(/\bsignTransaction\b/);
    expect(source).not.toMatch(/\bsubmitTx\b/);
    expect(source).not.toMatch(/\/api\/v1\/tx\/submit/);
  });

  it("extracts script and stylesheet asset URLs and ignores other link rels", () => {
    const urls = extractAssetUrls(HEALTHY_HTML, WEB_URL);
    expect(urls).toEqual([
      `${WEB_URL}/assets/index.js`,
      `${WEB_URL}/assets/index.css`,
      "https://cdn.example.com/fonts.css",
    ]);
  });

  it("parses CLI arguments in both space-separated and equals forms", () => {
    expect(
      parseArgs([
        "--web-url",
        WEB_URL,
        "--api-base-url=https://api.example.com",
        "--wallet-address",
        WALLET_ADDRESS,
        "--timeout-ms=5000",
      ])
    ).toEqual({
      webUrl: WEB_URL,
      apiBaseUrl: "https://api.example.com",
      walletAddress: WALLET_ADDRESS,
      timeoutMs: 5000,
      help: false,
    });
  });
});
