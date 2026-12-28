/**
 * E2E tests for the /app/status page (#1651).
 *
 * All external API calls are intercepted with page.route() so the tests
 * never depend on live Stellar testnet or Vercel infrastructure.
 */
import { test, expect } from "./fixtures";

const KEEPER_HEALTH_HEALTHY = {
  keepers: [
    {
      id: "accrual",
      intervalMs: 60_000,
      lastSuccessMs: Date.now() - 10_000,
      healthy: true,
    },
    {
      id: "migration",
      intervalMs: 300_000,
      lastSuccessMs: Date.now() - 30_000,
      healthy: true,
    },
  ],
  checkedAt: new Date().toISOString(),
};

const KEEPER_HEALTH_STALLED = {
  keepers: [
    {
      id: "accrual",
      intervalMs: 60_000,
      lastSuccessMs: Date.now() - 10_000_000,
      healthy: false,
    },
    {
      id: "migration",
      intervalMs: 300_000,
      lastSuccessMs: Date.now() - 30_000,
      healthy: true,
    },
  ],
  checkedAt: new Date().toISOString(),
};

const VAULT_STATE_ACTIVE = {
  protocol: "blend",
  adapterId: "CBLENDADAPTER",
  totalShares: 1_000_000,
  totalAssets: 1_050_000,
  paused: false,
};

test.describe("Status page (#1651)", () => {
  test("shows Operational state when all services are healthy", async ({
    page,
  }) => {
    await page.route("**/api/v1/health/ready", (route) =>
      route.fulfill({ status: 200, json: { status: "ok" } })
    );
    await page.route("**/api/v1/keepers/health", (route) =>
      route.fulfill({ status: 200, json: KEEPER_HEALTH_HEALTHY })
    );
    await page.route("**/api/v1/vaults*", (route) =>
      route.fulfill({ status: 200, json: VAULT_STATE_ACTIVE })
    );

    await page.goto("/app/status");

    const badge = page.getByTestId("overall-state-badge");
    await expect(badge).toBeVisible();
    await expect(badge).toContainText(/Operational/i);
  });

  test("shows Degraded state when /health/ready returns 503", async ({
    page,
  }) => {
    await page.route("**/api/v1/health/ready", (route) =>
      route.fulfill({ status: 503, json: { error: "Service Unavailable" } })
    );
    await page.route("**/api/v1/keepers/health", (route) =>
      route.fulfill({ status: 200, json: KEEPER_HEALTH_HEALTHY })
    );
    await page.route("**/api/v1/vaults*", (route) =>
      route.fulfill({ status: 200, json: VAULT_STATE_ACTIVE })
    );

    await page.goto("/app/status");

    const badge = page.getByTestId("overall-state-badge");
    await expect(badge).toBeVisible();
    await expect(badge).toContainText(/Degraded/i);
  });

  test("shows Outage state when the API is unreachable", async ({ page }) => {
    await page.route("**/api/v1/health/ready", (route) => route.abort());
    await page.route("**/api/v1/keepers/health", (route) => route.abort());
    await page.route("**/api/v1/vaults*", (route) => route.abort());

    await page.goto("/app/status");

    const badge = page.getByTestId("overall-state-badge");
    await expect(badge).toBeVisible();
    await expect(badge).toContainText(/Outage/i);
  });

  test("lists each keeper's last run time", async ({ page }) => {
    await page.route("**/api/v1/health/ready", (route) =>
      route.fulfill({ status: 200, json: { status: "ok" } })
    );
    await page.route("**/api/v1/keepers/health", (route) =>
      route.fulfill({ status: 200, json: KEEPER_HEALTH_HEALTHY })
    );
    await page.route("**/api/v1/vaults*", (route) =>
      route.fulfill({ status: 200, json: VAULT_STATE_ACTIVE })
    );

    await page.goto("/app/status");

    await expect(page.getByTestId("keeper-row-accrual")).toBeVisible();
    await expect(page.getByTestId("keeper-row-migration")).toBeVisible();
    await expect(page.getByTestId("keeper-last-run-accrual")).toBeVisible();
    await expect(page.getByTestId("keeper-last-run-migration")).toBeVisible();
  });

  test("shows stale accrual warning when heartbeat is older than 2× interval", async ({
    page,
  }) => {
    await page.route("**/api/v1/health/ready", (route) =>
      route.fulfill({ status: 200, json: { status: "ok" } })
    );
    await page.route("**/api/v1/keepers/health", (route) =>
      route.fulfill({ status: 200, json: KEEPER_HEALTH_STALLED })
    );
    await page.route("**/api/v1/vaults*", (route) =>
      route.fulfill({ status: 200, json: VAULT_STATE_ACTIVE })
    );

    await page.goto("/app/status");

    // Stale badge should appear for the accrual keeper
    await expect(page.getByTestId("keeper-stale-accrual")).toBeVisible();
    // Overall state should be Degraded
    await expect(page.getByTestId("overall-state-badge")).toContainText(
      /Degraded/i
    );
  });
});
