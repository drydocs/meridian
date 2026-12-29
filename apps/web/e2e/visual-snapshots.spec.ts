import { USDC_ISSUER } from "@meridian/shared";
import type { Page } from "@playwright/test";
import {
  test,
  expect,
  TEST_ADDRESS,
  DEFAULT_E2E_NETWORK,
  acknowledgeRiskDisclosure,
} from "./fixtures";

// Snapshot tests get no retries so visual regressions fail immediately.
test.describe.configure({ retries: 0 });

const FIXED_TIMESTAMP = "2026-01-15T12:00:00.000Z";
const FIXED_ENTRY_TIME = Math.floor(
  new Date("2026-01-14T12:00:00.000Z").getTime() / 1000
);

const SNAPSHOT_VAULTS = {
  vaults: [
    {
      id: "meridian-usdc",
      protocol: "meridian",
      asset: "USDC",
      name: "Meridian",
      label: "USDC Vault",
      apy: 5.25,
      tvl: 1234567,
      userBalance: 0,
      riskLevel: "safe",
    },
  ],
  recommendedVaultId: "meridian-usdc",
  updatedAt: FIXED_TIMESTAMP,
  cached: false,
};

const SNAPSHOT_POSITION = {
  vaultId: "meridian-usdc",
  shares: 42,
  deposited: 42,
  earned: 1.5,
  entryTime: FIXED_ENTRY_TIME,
};

const SNAPSHOT_OPTIONS = {
  maxDiffPixelRatio: 0.01,
  animations: "disabled" as const,
};

async function stubDeterministicApis(
  page: Page,
  options: { withPosition?: boolean } = {}
): Promise<void> {
  await page.route("**/api/v1/vaults*", (route) => {
    const view = new URL(route.request().url()).searchParams.get("view");
    if (view === "state") {
      return route.fulfill({
        json: {
          protocol: "blend",
          adapterId: "CBLENDSIMULATEDADAPTERADDRESS000000000000000000000000000",
          totalShares: 123456.78,
          totalAssets: 129629.62,
          paused: false,
        },
      });
    }
    if (view === "history") {
      return route.fulfill({
        json: {
          vaultId: "meridian-usdc",
          contractId:
            "CVAULTSIMULATEDCONTRACTADDRESS00000000000000000000000000",
          actions: [],
          updatedAt: FIXED_TIMESTAMP,
        },
      });
    }
    if (view === "events") {
      return route.fulfill({
        json: {
          events: [],
          latestLedger: 500000,
        },
      });
    }
    return route.fulfill({ json: SNAPSHOT_VAULTS });
  });

  await page.route(`**/api/v1/positions/${TEST_ADDRESS}/history*`, (route) =>
    route.fulfill({
      json: {
        publicKey: TEST_ADDRESS,
        days: 30,
        snapshots: [],
      },
    })
  );

  await page.route(`**/api/v1/positions/${TEST_ADDRESS}`, (route) =>
    route.fulfill({
      json: {
        positions: options.withPosition ? [SNAPSHOT_POSITION] : [],
      },
    })
  );

  await page.route(`**/accounts/${TEST_ADDRESS}`, (route) =>
    route.fulfill({
      json: {
        balances: [
          {
            asset_type: "credit_alphanum4",
            asset_code: "USDC",
            asset_issuer: USDC_ISSUER[DEFAULT_E2E_NETWORK],
            balance: "1000.0000000",
          },
        ],
      },
    })
  );
}

test.describe("visual snapshots", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    const isDesktop = testInfo.project.name === "chromium";
    await page.setViewportSize(
      isDesktop ? { width: 1280, height: 720 } : { width: 390, height: 844 }
    );
    await page.clock.setFixedTime(new Date(FIXED_TIMESTAMP));
  });

  test("dashboard", async ({ page, mockFreighter }) => {
    await stubDeterministicApis(page);
    await mockFreighter();
    await page.goto("./");

    await expect(page.getByText("5.25")).toBeVisible();
    await expect(
      page.locator("main").getByRole("button", { name: "Connect Wallet" })
    ).toBeVisible();

    await expect(page).toHaveScreenshot("dashboard.png", SNAPSHOT_OPTIONS);
  });

  test("risk modal", async ({ page, mockFreighter }) => {
    await stubDeterministicApis(page);
    await mockFreighter();
    await page.goto("./");

    await expect(page.getByText("5.25")).toBeVisible();
    await page
      .locator("main")
      .getByRole("button", { name: "Connect Wallet" })
      .click();
    await expect(page.getByTestId("risk-disclosure")).toBeVisible();

    await expect(page).toHaveScreenshot("risk-modal.png", SNAPSHOT_OPTIONS);
  });

  test("deposit tab", async ({ page, mockFreighter }) => {
    await stubDeterministicApis(page);
    await mockFreighter();
    await page.goto("./");

    await page
      .locator("main")
      .getByRole("button", { name: "Connect Wallet" })
      .click();
    await acknowledgeRiskDisclosure(page);

    await expect(page.getByTestId("vault-tab-deposit")).toBeVisible();
    await expect(page.getByTestId("vault-deposit-max")).toBeVisible();

    await expect(page).toHaveScreenshot("deposit-tab.png", SNAPSHOT_OPTIONS);
  });

  test("withdraw tab", async ({ page, mockFreighter }) => {
    await stubDeterministicApis(page, { withPosition: true });
    await mockFreighter();
    await page.goto("./");

    await page
      .locator("main")
      .getByRole("button", { name: "Connect Wallet" })
      .click();
    await acknowledgeRiskDisclosure(page);

    await page.getByTestId("vault-tab-withdraw").click();
    await expect(
      page.getByTestId("vault-withdraw-submit-meridian-usdc")
    ).toBeVisible();
    await expect(page.getByTestId("yield-history-empty")).toBeVisible();

    await expect(page).toHaveScreenshot("withdraw-tab.png", SNAPSHOT_OPTIONS);
  });

  test("status page", async ({ page }) => {
    await stubDeterministicApis(page);
    await page.goto("./status");

    await expect(page.locator("h1")).toBeVisible();
    await expect(page.getByTestId("vault-state-badge")).toBeVisible();

    await expect(page).toHaveScreenshot("status-page.png", SNAPSHOT_OPTIONS);
  });

  test("admin login", async ({ page, mockFreighter }) => {
    await stubDeterministicApis(page);
    await mockFreighter();
    await page.goto("./admin");

    await expect(
      page.getByRole("button", { name: "Connect Wallet" })
    ).toBeVisible();

    await expect(page).toHaveScreenshot("admin-login.png", SNAPSHOT_OPTIONS);
  });
});
