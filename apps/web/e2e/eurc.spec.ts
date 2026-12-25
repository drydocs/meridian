import {
  test,
  expect,
  TEST_ADDRESS,
  acknowledgeRiskDisclosure,
} from "./fixtures";

const EURC_POSITION = {
  vaultId: "meridian-eurc",
  shares: 25,
  deposited: 25,
  earned: 0.75,
  entryTime: Math.floor(Date.now() / 1000) - 86_400,
};

const FAKE_VAULT_STATE = {
  protocol: "meridian",
  adapterId: "blend",
  totalShares: 1000,
  totalAssets: 1000,
  paused: false,
};

test.describe("two-asset dashboard (EURC)", () => {
  test("asset switch appears with two assets and not with one", async ({
    page,
    mockWallet,
    mockVaults,
  }) => {
    await mockWallet();
    await mockVaults({ assets: ["USDC"] });
    await page.goto("./");

    await expect(page.getByText("5.25")).toBeVisible();
    await expect(page.getByTestId("asset-switch")).toHaveCount(0);

    await mockVaults({ assets: ["USDC", "EURC"] });
    await page.reload();

    await expect(page.getByTestId("asset-switch")).toBeVisible();
    await expect(page.getByTestId("asset-switch-USDC")).toBeVisible();
    await expect(page.getByTestId("asset-switch-EURC")).toBeVisible();
  });

  test("selecting EURC shows the EURC APY and € formatted balance", async ({
    page,
    mockWallet,
    mockVaults,
  }) => {
    await mockWallet();
    await mockVaults({ assets: ["USDC", "EURC"], eurcBalance: "500.0000000" });
    await page.route(`**/api/v1/positions/${TEST_ADDRESS}`, (route) =>
      route.fulfill({ json: { positions: [] } })
    );

    await page.goto("./");
    await page
      .locator("main")
      .getByRole("button", { name: "Connect Wallet" })
      .click();
    await acknowledgeRiskDisclosure(page);

    await expect(page.getByText("5.25")).toBeVisible();
    await page.getByTestId("asset-switch-EURC").click();

    await expect(page.getByTestId("asset-switch-EURC")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.getByText("4.10")).toBeVisible();
    await expect(page.getByText(/€500\.00/)).toBeVisible();
  });

  test("deposit request body carries the EURC vault id", async ({
    page,
    mockWallet,
    mockVaults,
  }) => {
    let depositBody: Record<string, unknown> | undefined;

    await mockWallet();
    await mockVaults({ assets: ["USDC", "EURC"], eurcBalance: "500.0000000" });
    await page.route(`**/api/v1/positions/${TEST_ADDRESS}`, (route) =>
      route.fulfill({ json: { positions: [] } })
    );
    await page.route("**/api/v1/vault/state*", (route) =>
      route.fulfill({ json: FAKE_VAULT_STATE })
    );
    await page.route("**/api/v1/tx/deposit", (route) => {
      depositBody = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({
        json: { xdr: "AAAA", fee: "125000", simulationResult: "100000000" },
      });
    });

    await page.goto("./");
    await page
      .locator("main")
      .getByRole("button", { name: "Connect Wallet" })
      .click();
    await acknowledgeRiskDisclosure(page);

    await page.getByTestId("asset-switch-EURC").click();
    await expect(page.getByTestId("deposit-target")).toContainText(
      "EURC Vault"
    );

    await page.getByPlaceholder("0.00").fill("25");
    await page.getByTestId("vault-deposit-submit").click();

    await expect(page.getByTestId("transaction-simulation-dialog")).toBeVisible();
    expect(depositBody).toMatchObject({
      vaultId: "meridian-eurc",
      amount: "25",
    });
  });

  test("withdraw request body carries the EURC vault id and shares", async ({
    page,
    mockWallet,
    mockVaults,
  }) => {
    let withdrawBody: Record<string, unknown> | undefined;

    await mockWallet();
    await mockVaults({ assets: ["USDC", "EURC"] });
    await page.route(`**/api/v1/positions/${TEST_ADDRESS}`, (route) =>
      route.fulfill({ json: { positions: [EURC_POSITION] } })
    );
    await page.route("**/api/v1/vault/state*", (route) =>
      route.fulfill({ json: FAKE_VAULT_STATE })
    );
    await page.route("**/api/v1/tx/withdraw", (route) => {
      withdrawBody = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({
        json: { xdr: "AAAA", fee: "125000", simulationResult: "100000000" },
      });
    });

    await page.goto("./");
    await page
      .locator("main")
      .getByRole("button", { name: "Connect Wallet" })
      .click();
    await acknowledgeRiskDisclosure(page);

    await page.getByTestId("asset-switch-EURC").click();
    await page.getByTestId("vault-tab-withdraw").click();
    await page.getByTestId("vault-withdraw-mode-shares-meridian-eurc").click();
    await page.getByPlaceholder("0.00").fill("10");
    await page.getByTestId("vault-withdraw-submit-meridian-eurc").click();

    await expect(page.getByTestId("transaction-simulation-dialog")).toBeVisible();
    expect(withdrawBody).toMatchObject({
      vaultId: "meridian-eurc",
      shares: "10",
    });
  });

  test("?asset=EURC opens on EURC", async ({
    page,
    mockWallet,
    mockVaults,
  }) => {
    await mockWallet();
    await mockVaults({ assets: ["USDC", "EURC"] });

    await page.goto("./?asset=EURC");

    await expect(page.getByTestId("asset-switch-EURC")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.getByText("4.10")).toBeVisible();
  });

  test("wallet without a EURC trustline sees the missing-trustline message for EURC and not USDC", async ({
    page,
    mockWallet,
    mockVaults,
  }) => {
    await mockWallet();
    await mockVaults({ assets: ["USDC", "EURC"], trustlines: ["USDC"] });
    await page.route(`**/api/v1/positions/${TEST_ADDRESS}`, (route) =>
      route.fulfill({ json: { positions: [] } })
    );

    await page.goto("./");
    await page
      .locator("main")
      .getByRole("button", { name: "Connect Wallet" })
      .click();
    await acknowledgeRiskDisclosure(page);

    // On USDC, the wallet has a USDC trustline so no missing-trustline notice appears.
    await expect(
      page.getByText(/Your wallet is missing the USDC trustline/i)
    ).toHaveCount(0);
    await expect(
      page.getByText(/Your wallet is missing the EURC trustline/i)
    ).toHaveCount(0);

    // Switching to EURC shows the EURC missing-trustline notice and not USDC's.
    await page.getByTestId("asset-switch-EURC").click();
    await expect(
      page.getByText(/Your wallet is missing the EURC trustline/i)
    ).toBeVisible();
    await expect(
      page.getByText(/Your wallet is missing the USDC trustline/i)
    ).toHaveCount(0);
  });
});
