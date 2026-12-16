import { USDC_ISSUER } from "@meridian/shared";
import {
  test,
  expect,
  TEST_ADDRESS,
  acknowledgeRiskDisclosure,
  FAKE_VAULTS,
} from "./fixtures";

const PENDING_HASH = "a".repeat(64);

test.describe("submitted transaction reconciliation", () => {
  test("shows Confirming without Retry when submit returns PENDING and reconciles to Confirmed", async ({
    page,
    mockWallet,
  }) => {
    let statusPolls = 0;

    await page.route("**/api/v1/vaults", (route) =>
      route.fulfill({ json: FAKE_VAULTS })
    );
    await page.route("**/api/v1/vaults?view=state", (route) =>
      route.fulfill({
        json: {
          protocol: "meridian",
          adapterId: "blend",
          totalShares: 1000,
          totalAssets: 1000,
          paused: false,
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
              asset_issuer: USDC_ISSUER["testnet"],
              balance: "1000.0000000",
            },
            {
              asset_type: "credit_alphanum12",
              asset_code: "mUSDC",
              asset_issuer: USDC_ISSUER["testnet"],
              balance: "0.0000000",
            },
          ],
        },
      })
    );
    await page.route("**/api/v1/tx/deposit", (route) =>
      route.fulfill({
        json: {
          xdr: "MOCK_DEPOSIT_XDR",
          fee: "100",
          simulationResult: "100000000",
        },
      })
    );
    await page.route("**/api/v1/tx/submit", (route) =>
      route.fulfill({
        status: 202,
        json: {
          hash: PENDING_HASH,
          status: "PENDING",
        },
      })
    );
    await page.route(`**/api/v1/tx/${PENDING_HASH}`, (route) => {
      statusPolls += 1;
      return route.fulfill({
        json: {
          hash: PENDING_HASH,
          status: statusPolls >= 2 ? "SUCCESS" : "NOT_FOUND",
        },
      });
    });

    await mockWallet({ signBehavior: "approve" });
    await page.goto("./");

    await page
      .locator("main")
      .getByRole("button", { name: "Connect Wallet" })
      .click();
    await acknowledgeRiskDisclosure(page);
    await expect(page.getByTestId("vault-tab-deposit")).toBeVisible();

    await page.getByPlaceholder("0.00").fill("10");
    await page.getByTestId("vault-deposit-submit").click();

    // Confirm the transaction review dialog if present
    const confirmBtn = page.getByRole("button", { name: /Confirm|Sign/i });
    if (await confirmBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
      await confirmBtn.click();
    }

    const activityItem = page.getByTestId("local-activity-item").first();
    await expect(activityItem).toBeVisible({ timeout: 10_000 });
    await expect(activityItem.getByText("Confirming")).toBeVisible();
    await expect(activityItem.getByText("Retry")).toHaveCount(0);
    await expect(
      activityItem.getByRole("link", { name: "View tx" })
    ).toBeVisible();

    // Wait for the 5s polling loop to observe SUCCESS
    await expect(activityItem.getByText("Confirmed")).toBeVisible({
      timeout: 20_000,
    });
  });
});
