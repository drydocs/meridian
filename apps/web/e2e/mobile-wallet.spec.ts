import { USDC_ISSUER } from "@meridian/shared";
import {
  test,
  expect,
  TEST_ADDRESS,
  FAKE_VAULTS,
  DEFAULT_E2E_NETWORK,
  acknowledgeRiskDisclosure,
} from "./fixtures";

async function openMobileWalletPairing(page: import("@playwright/test").Page) {
  const pickerToggle = page.getByTestId("wallet-picker-toggle");
  if (await pickerToggle.isVisible()) {
    await pickerToggle.click();
    await page.getByTestId("wallet-picker-option-walletconnect").click();
  } else {
    // On mobile viewports (<640px) the header wallet picker is hidden and the
    // inline Connect Wallet button connects through the persisted selection.
    await page.evaluate(() => {
      window.localStorage.setItem("meridian-selected-wallet", "walletconnect");
    });
    await page
      .locator("main")
      .getByRole("button", { name: "Connect Wallet" })
      .click();
  }
  await acknowledgeRiskDisclosure(page);
}

test.describe("mobile wallet (WalletConnect v2)", () => {
  test("shows the pairing dialog after choosing Mobile wallet", async ({
    page,
    mockWalletConnect,
  }) => {
    await mockWalletConnect();
    await page.goto("./");

    await openMobileWalletPairing(page);

    await expect(page.getByTestId("pairing-dialog")).toBeVisible();
    await expect(page.getByTestId("pairing-copy-link")).toBeVisible();
  });

  test("approving the session connects and shows the address", async ({
    page,
    mockWalletConnect,
  }) => {
    const wc = await mockWalletConnect();
    await page.goto("./");

    await openMobileWalletPairing(page);
    await expect(page.getByTestId("pairing-dialog")).toBeVisible();

    await wc.approveSession();

    await expect(page.getByTestId("pairing-dialog")).toHaveCount(0);
    await expect(page.getByText("GBBD...FLA5")).toBeVisible();
    await expect(page.getByTestId("vault-tab-deposit")).toBeVisible();
  });

  test("a deposit sends one stellar_signXDR request", async ({
    page,
    mockWalletConnect,
  }) => {
    await page.route("**/api/v1/vaults", (route) =>
      route.fulfill({ json: FAKE_VAULTS })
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
    await page.route("**/api/v1/tx/deposit", (route) =>
      route.fulfill({
        json: {
          xdr: "AAAAAgAAAABMOCK_DEPOSIT_XDR",
          fee: "125000",
          simulationResult: "100000000",
          networkPassphrase:
            DEFAULT_E2E_NETWORK === "testnet"
              ? "Test SDF Network ; September 2015"
              : "Public Global Stellar Network ; September 2015",
        },
      })
    );

    const wc = await mockWalletConnect({ signBehavior: "decline" });
    await page.goto("./");

    await openMobileWalletPairing(page);
    await expect(page.getByTestId("pairing-dialog")).toBeVisible();
    await wc.approveSession();
    await expect(page.getByTestId("vault-tab-deposit")).toBeVisible();

    await page.getByPlaceholder("0.00").fill("10");
    await page.getByTestId("vault-deposit-submit").click();

    await page.getByTestId("simulation-confirm").click();

    await expect(page.getByText(/You declined the request/)).toBeVisible({
      timeout: 15_000,
    });

    const requests = await wc.getRequests();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.request.method).toBe("stellar_signXDR");
    expect(requests[0]?.request.params.xdr).toBe("AAAAAgAAAABMOCK_DEPOSIT_XDR");
  });

  test("Disconnect ends the session", async ({ page, mockWalletConnect }) => {
    const wc = await mockWalletConnect();
    await page.goto("./");

    await openMobileWalletPairing(page);
    await expect(page.getByTestId("pairing-dialog")).toBeVisible();
    await wc.approveSession();
    await expect(page.getByText("GBBD...FLA5")).toBeVisible();

    await page.getByRole("button", { name: "Disconnect" }).click();

    await expect(page.getByText(/Connect your wallet/i)).toBeVisible();
    await expect(page.getByTestId("vault-tab-deposit")).toHaveCount(0);

    const disconnects = await wc.getDisconnects();
    expect(disconnects).toHaveLength(1);
    expect(disconnects[0]?.topic).toBe("e2e-wc-topic");
  });

  test("cancelling the dialog abandons the pairing", async ({
    page,
    mockWalletConnect,
  }) => {
    await mockWalletConnect();
    await page.goto("./");

    await openMobileWalletPairing(page);
    await expect(page.getByTestId("pairing-dialog")).toBeVisible();

    await page.getByTestId("pairing-cancel").click();

    await expect(page.getByTestId("pairing-dialog")).toHaveCount(0);
    await expect(
      page.locator("main").getByRole("button", { name: "Connect Wallet" })
    ).toBeVisible();
  });
});
