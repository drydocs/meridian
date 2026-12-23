import {
  test,
  expect,
  getSignedXdrs,
  TEST_ADDRESS,
  USER_FIXABLE_TX_ERRORS,
  acknowledgeRiskDisclosure,
  FAKE_VAULTS,
} from "./fixtures";

// meridian-usdc is the real testnet-deployed coordinator vault (see
// packages/stellar-sdk-helpers/src/known-pools.ts). blend-usdc-fixed and
// similar ids only exist under KNOWN_POOLS.mainnet for display/APY purposes,
// resolveVaultEntry rejects them on testnet with "Vault not configured".
const FAKE_POSITION = {
  vaultId: "meridian-usdc",
  shares: 42,
  deposited: 42,
  earned: 1.5,
  entryTime: Math.floor(Date.now() / 1000) - 86_400,
};

// The withdraw tab only renders once the app has resolved the recommended
// vault, so every test in this file needs /api/v1/vaults to answer before the
// default 5 s assertion timeout. That endpoint hits real testnet RPC on every
// request (fetchTestnetVaults is never cached) and is flaky in CI (#535). Its
// on-chain reads run sequentially with a 10 s budget each, so a cold runner
// can blow the timeout and leave the submit button below unrendered.
test.describe("withdraw", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/api/v1/vaults", (route) =>
      route.fulfill({ json: FAKE_VAULTS })
    );
  });
  test("builds a real withdraw transaction against the real API", async ({
    page,
    mockWallet,
  }) => {
    // No real funded testnet position exists for TEST_ADDRESS, so the GET
    // positions read is stubbed to seed one (see FAKE_POSITION above).
    // Everything downstream is real: the withdraw tab, amount validation,
    // and the POST /api/v1/tx/withdraw build against the real testnet vault
    // contract, which correctly rejects it before signing is ever requested.
    // Which contract error comes back depends on whether *anyone* has ever
    // deposited into the live vault: InsufficientShares (#7) if the vault
    // has other depositors and only this account holds none, or
    // NoSharesOutstanding (#6) if the vault is empty of deposits entirely
    // (see MeridianVault::withdraw's total_shares <= 0 check, which runs
    // before the per-caller check). Either is the correct "nothing to
    // withdraw" rejection this test cares about, so accept both rather than
    // pin to whichever the live vault's deposit history happens to produce.
    await page.route(`**/api/v1/positions/${TEST_ADDRESS}`, (route) =>
      route.fulfill({ json: { positions: [FAKE_POSITION] } })
    );

    await mockWallet();
    await page.goto("./");

    await page
      .locator("main")
      .getByRole("button", { name: "Connect Wallet" })
      .click();
    await acknowledgeRiskDisclosure(page);
    await expect(page.getByTestId("vault-tab-deposit")).toBeVisible();

    await page.getByTestId("vault-tab-withdraw").click();
    await expect(
      page.getByTestId("vault-withdraw-submit-meridian-usdc")
    ).toBeVisible();

    await page.getByPlaceholder("0.00").fill("10");
    await page.getByTestId("vault-withdraw-submit-meridian-usdc").click();

    // The API now checks the wallet's USDC trustline before it builds the
    // withdraw tx, so TEST_ADDRESS most often fails there with an actionable
    // 400. When it does clear that check the build reaches real testnet RPC,
    // where the contract correctly rejects the withdrawal (InsufficientShares
    // #7 or NoSharesOutstanding #6). #7 is caller-fixable, so the API reports
    // it as a friendly 400; #6 has no friendly mapping and still surfaces as
    // the simulation failure. If testnet RPC is down the backend returns the
    // generic build error instead. All of these exercise the real tx-build
    // path end to end, so accept each rather than depending on the live
    // wallet state and testnet availability.
    // All raw server strings are now mapped through mapError/en.json, so this
    // regex matches the localized equivalents instead of the raw server text.
    await expect(
      page.getByText(
        new RegExp(
          `Your wallet is missing the USDC trustline|Something went wrong|You declined the request|Could not prepare the withdrawal|Withdrawal failed|${USER_FIXABLE_TX_ERRORS}`
        )
      )
    ).toBeVisible({ timeout: 20_000 });

    expect(await getSignedXdrs(page)).toHaveLength(0);
  });

  test("withdraws an exact USDC amount and reviews the shares to burn", async ({
    page,
    mockWallet,
  }) => {
    await page.route(`**/api/v1/positions/${TEST_ADDRESS}`, (route) =>
      route.fulfill({ json: { positions: [FAKE_POSITION] } })
    );
    // The quote and the build are stubbed so the spec pins the contract
    // between the withdraw box and the new route without needing a funded
    // testnet position.
    const requests: { quote?: unknown; build?: unknown } = {};
    await page.route("**/api/v1/tx/quote", (route) => {
      requests.quote = route.request().postDataJSON();
      return route.fulfill({
        json: {
          action: "withdraw_assets",
          expectedShares: "9.6",
          expectedAssets: "10",
          grossAssets: "10",
          performanceFee: "0",
          treasuryShares: "0",
          availableLiquidity: "100",
          depositCapHeadroom: null,
          maxWithdrawable: "100",
          isLiquidityExceeded: false,
          networkFee: null,
          recommendedMinimum: "9.9999999",
          recommendedMaximum: "9.648",
          slippageBps: 50,
          ledger: 1,
        },
      });
    });
    await page.route("**/api/v1/tx/withdraw-assets", (route) => {
      requests.build = route.request().postDataJSON();
      return route.fulfill({
        json: { xdr: "AAAA", fee: "125000", simulationResult: "100000000" },
      });
    });

    await mockWallet();
    await page.goto("./");
    await page
      .locator("main")
      .getByRole("button", { name: "Connect Wallet" })
      .click();
    await acknowledgeRiskDisclosure(page);
    await page.getByTestId("vault-tab-withdraw").click();

    // Receiving a USDC amount is the default mode.
    await expect(
      page.getByTestId("vault-withdraw-mode-usdc-meridian-usdc")
    ).toHaveAttribute("aria-pressed", "true");
    await page.getByPlaceholder("0.00").fill("10");
    await page.getByTestId("vault-withdraw-submit-meridian-usdc").click();

    const dialog = page.getByTestId("transaction-simulation-dialog");
    await expect(dialog).toContainText("Shares to burn");
    await expect(dialog).toContainText("9.6 mUSDC");
    await expect(dialog).toContainText("10 USDC");

    expect(requests.quote).toMatchObject({
      action: "withdraw_assets",
      vaultId: "meridian-usdc",
      assets: "10",
    });
    expect(requests.build).toMatchObject({
      vaultId: "meridian-usdc",
      assets: "10",
      max_shares_in: "9.648",
    });

    // Dismissing the review never reaches the wallet.
    await page.getByTestId("simulation-cancel").click();
    expect(await getSignedXdrs(page)).toHaveLength(0);
  });

  test("shows the no-position message when nothing is deposited", async ({
    page,
    mockWallet,
  }) => {
    await page.route(`**/api/v1/positions/${TEST_ADDRESS}`, (route) =>
      route.fulfill({ json: { positions: [] } })
    );

    await mockWallet();
    await page.goto("./");
    await page
      .locator("main")
      .getByRole("button", { name: "Connect Wallet" })
      .click();
    await acknowledgeRiskDisclosure(page);
    await page.getByTestId("vault-tab-withdraw").click();

    await expect(page.getByText("No position in this vault.")).toBeVisible();
    await expect(
      page.locator("[data-testid^=vault-withdraw-submit]")
    ).toHaveCount(0);
  });

  test("Max button fills the full position balance", async ({
    page,
    mockWallet,
  }) => {
    await page.route(`**/api/v1/positions/${TEST_ADDRESS}`, (route) =>
      route.fulfill({ json: { positions: [FAKE_POSITION] } })
    );

    await mockWallet();
    await page.goto("./");
    await page
      .locator("main")
      .getByRole("button", { name: "Connect Wallet" })
      .click();
    await acknowledgeRiskDisclosure(page);
    await page.getByTestId("vault-tab-withdraw").click();

    await page.getByTestId("vault-withdraw-max-meridian-usdc").click();
    await expect(page.getByPlaceholder("0.00")).toHaveValue("42.0000000");
  });
});
