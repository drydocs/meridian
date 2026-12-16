#!/usr/bin/env tsx
/**
 * Smoke test against a running local stack (`docker compose up -d && pnpm dev`).
 * Verifies `/health` is reachable and `POST /api/v1/admin/challenge` succeeds
 * against the local Redis + Upstash REST proxy.
 */

const API_URL = (process.env.VITE_API_URL ?? "http://localhost:3001").replace(
  /\/+$/,
  ""
);
const TEST_ADMIN_ADDRESS =
  process.env.SMOKE_ADMIN_ADDRESS ??
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

async function main(): Promise<void> {
  const healthRes = await fetch(`${API_URL}/health`);
  if (!healthRes.ok) {
    throw new Error(
      `Health check failed: GET ${API_URL}/health returned ${healthRes.status}`
    );
  }

  const challengeRes = await fetch(`${API_URL}/api/v1/admin/challenge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address: TEST_ADMIN_ADDRESS }),
  });

  if (challengeRes.status === 503) {
    throw new Error(
      `Admin challenge returned 503: Upstash REST proxy or Redis is not reachable`
    );
  }
  // Expected: 200 (if TEST_ADMIN_ADDRESS is the vault admin) or 403 (valid
  // non-admin address rejected after RPC/store checks). Any 5xx indicates a
  // broken local stack.
  if (challengeRes.status >= 500) {
    const text = await challengeRes.text();
    throw new Error(
      `Admin challenge failed with ${challengeRes.status}: ${text}`
    );
  }

  const body = (await challengeRes.json()) as Record<string, unknown>;
  console.log(
    `Smoke test passed: POST /api/v1/admin/challenge -> ${challengeRes.status}`,
    body
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
