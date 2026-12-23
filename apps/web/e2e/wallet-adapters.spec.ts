import { USDC_ISSUER } from "@meridian/shared";
import type { Page } from "@playwright/test";
import {
  test,
  expect,
  TEST_ADDRESS,
  FAKE_VAULTS,
  DEFAULT_E2E_NETWORK,
  acknowledgeRiskDisclosure,
  getAdapterSigns,
  type ExposedWalletAdapterId,
} from "./fixtures";

async function stubDepositFlow(page: Page): Promise<void> {
  await page.route("**/api/v1/vaults", (route) =>
    route.fulfill({ json: FAKE_VAULTS })
  );
  await page.route(`**/api/v1/positions/${TEST_ADDRESS}`, (route) =>
    route.fulfill({ json: { positions: [] } })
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
}

async function connectWithAdapter(
  page: Page,
  walletId: ExposedWalletAdapterId
): Promise<void> {
  const pickerToggle = page.getByTestId("wallet-picker-toggle");
  if (await pickerToggle.isVisible()) {
    await pickerToggle.click();
    await page.getByTestId(`wallet-picker-option-${walletId}`).click();
  } else {
    // On mobile viewports (<640px) the header wallet picker is hidden and the
    // inline Connect Wallet button connects through the persisted selection.
    await page.evaluate((id) => {
      window.localStorage.setItem("meridian-selected-wallet", id);
    }, walletId);
    await page
      .locator("main")
      .getByRole("button", { name: "Connect Wallet" })
      .click();
  }
  await acknowledgeRiskDisclosure(page);
}

const ADAPTER_CASES: Array<{
  walletId: ExposedWalletAdapterId;
  label: string;
}> = [
  { walletId: "freighter", label: "Freighter" },
  { walletId: "lobstr", label: "LOBSTR" },
  { walletId: "xbull", label: "xBull" },
];

for (const { walletId, label } of ADAPTER_CASES) {
  test.describe(`${label} wallet adapter`, () => {
    test(`connects with ${label}`, async ({
      page,
      mockFreighter,
      mockLobstr,
      mockXBull,
    }) => {
      const setupMock =
        walletId === "freighter"
          ? mockFreighter
          : walletId === "lobstr"
            ? mockLobstr
            : mockXBull;

      await page.route("**/api/v1/vaults", (route) =>
        route.fulfill({ json: FAKE_VAULTS })
      );
      await setupMock();
      await page.goto("./");

      await connectWithAdapter(page, walletId);

      await expect(page.getByText("GBBD...FLA5")).toBeVisible();
      await expect(page.getByTestId("vault-tab-deposit")).toBeVisible();
      const selected = await page.evaluate(() =>
        window.localStorage.getItem("meridian-selected-wallet")
      );
      expect(selected).toBe(walletId);
    });

    test(`handles sign decline with ${label}`, async ({
      page,
      mockFreighter,
      mockLobstr,
      mockXBull,
    }) => {
      const setupMock =
        walletId === "freighter"
          ? mockFreighter
          : walletId === "lobstr"
            ? mockLobstr
            : mockXBull;

      await stubDepositFlow(page);
      await setupMock({ signBehavior: "decline" });
      await page.goto("./");

      await connectWithAdapter(page, walletId);
      await expect(page.getByTestId("vault-tab-deposit")).toBeVisible();

      await page.getByPlaceholder("0.00").fill("10");
      await page.getByTestId("vault-deposit-submit").click();
      await page.getByTestId("simulation-confirm").click();

      await expect(page.getByText(/You declined the request/)).toBeVisible({
        timeout: 15_000,
      });

      const signs = await getAdapterSigns(page);
      expect(signs).toEqual([{ walletId, xdr: "AAAAAgAAAABMOCK_DEPOSIT_XDR" }]);
    });
  });
}
