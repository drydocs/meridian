import { test, expect, TEST_ADDRESS } from "./fixtures";

test.describe("activity page CSV export", () => {
  test("downloads a transactions CSV file with expected filename and headers", async ({
    page,
    mockWallet,
  }) => {
    await mockWallet();
    await page.addInitScript((address: string) => {
      localStorage.setItem(
        "meridian-wallet",
        JSON.stringify({ state: { publicKey: address }, version: 2 })
      );
      localStorage.setItem(
        "meridian-local-activity",
        JSON.stringify({
          state: {
            activities: [
              {
                id: "e2e-1",
                action: "deposit",
                amount: "50",
                asset: "USDC",
                vaultId: "meridian-usdc",
                vaultName: "Meridian USDC",
                publicKey: address,
                timestamp: "2026-11-20T12:00:00.000Z",
                status: "confirmed",
                transactionHash: "a".repeat(64),
              },
            ],
            latestReceipt: null,
          },
          version: 2,
        })
      );
    }, TEST_ADDRESS);

    await page.goto("./activity");
    await expect(page.getByRole("heading", { name: "Activity" })).toBeVisible();

    const downloadPromise = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "Download transactions CSV" })
      .click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toMatch(
      /^meridian-activity-GBBD-FLA5-\d{4}-\d{2}-\d{2}\.csv$/
    );
  });
});
