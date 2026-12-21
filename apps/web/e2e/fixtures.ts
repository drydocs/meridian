import { test as base, expect, type Page } from "@playwright/test";
import { EURC_ISSUER, MUSDC_ISSUER, USDC_ISSUER } from "@meridian/shared";

// A syntactically valid-looking but not-actually-funded testnet address.
// Horizon returns 404 for it, which the app's balance/trustline checks
// already handle gracefully (fail open), so it exercises real code paths
// without depending on a real funded account existing.
export const TEST_ADDRESS =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

// Caller-fixable vault contract rejections come back as HTTP 400 with these
// messages instead of the raw simulation failure (packages/api-core/src/tx.ts),
// so specs that sample the live vault accept them alongside the rest.
// These are the localized messages produced by mapError / en.json errors.*.
export const USER_FIXABLE_TX_ERRORS =
  "Deposits are paused|You don't have enough shares for this withdrawal|Withdrawal returned less than your minimum|Slippage tolerance exceeded";

export const FAKE_VAULTS = {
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
  updatedAt: new Date().toISOString(),
  cached: false,
};

// Mirrors APP_NETWORK in packages/shared/src/constants.ts: testnet only when
// STELLAR_NETWORK=testnet, otherwise mainnet. Keeps NetworkMismatchBanner
// hidden in tests that aren't about networks.
export const DEFAULT_E2E_NETWORK =
  process.env.STELLAR_NETWORK === "testnet" ? "testnet" : "mainnet";
export const MISMATCHED_E2E_NETWORK =
  DEFAULT_E2E_NETWORK === "testnet" ? "mainnet" : "testnet";

export interface MockWalletOptions {
  installed?: boolean;
  authorized?: boolean;
  address?: string;
  /**
   * Network the wallet reports. Defaults to the app's network. Pass
   * MISMATCHED_E2E_NETWORK to trigger the mismatch banner, or null to
   * simulate a wallet whose network can't be determined.
   */
  network?: string | null;
  signBehavior?: "approve" | "decline";
}

export const FAKE_EURC_VAULT = {
  id: "meridian-eurc",
  protocol: "meridian",
  asset: "EURC",
  name: "Meridian",
  label: "EURC Vault",
  apy: 4.1,
  tvl: 987654,
  userBalance: 0,
  riskLevel: "safe",
};

export interface MockVaultsOptions {
  assets?: ("USDC" | "EURC")[];
  /** Override which trustlines are present on the stubbed Horizon account. */
  trustlines?: ("USDC" | "EURC")[];
  usdcBalance?: string;
  eurcBalance?: string;
}

type Fixtures = {
  mockWallet: (opts?: MockWalletOptions) => Promise<void>;
  mockVaults: (opts?: MockVaultsOptions) => Promise<void>;
};

export const test = base.extend<Fixtures>({
  mockWallet: async ({ page }, use) => {
    await use(async (opts = {}) => {
      const installed = opts.installed ?? true;
      const authorized = opts.authorized ?? true;
      const address = opts.address ?? TEST_ADDRESS;
      const signBehavior = opts.signBehavior ?? "decline";
      const network =
        opts.network === undefined ? DEFAULT_E2E_NETWORK : opts.network;

      await page.addInitScript(
        (init: {
          installed: boolean;
          authorized: boolean;
          address: string;
          signBehavior: "approve" | "decline";
          network: string | null;
        }) => {
          const w = window as unknown as {
            __E2E_MOCK_WALLET__?: unknown;
            __E2E_SIGNED_XDRS__?: string[];
          };
          w.__E2E_SIGNED_XDRS__ = [];
          w.__E2E_MOCK_WALLET__ = {
            installed: init.installed,
            authorized: init.authorized,
            address: init.address,
            network: init.network ?? undefined,
            sign: async (xdr: string) => {
              w.__E2E_SIGNED_XDRS__!.push(xdr);
              if (init.signBehavior === "decline") {
                throw new Error("User declined access");
              }
              return `MOCK_SIGNED:${xdr}`;
            },
          };
        },
        { installed, authorized, address, signBehavior, network }
      );
    });
  },
  mockVaults: async ({ page }, use) => {
    await use(async (opts = {}) => {
      const assets = opts.assets ?? ["USDC"];
      const trustlines = opts.trustlines ?? assets;
      const usdcBalance = opts.usdcBalance ?? "1000.0000000";
      const eurcBalance = opts.eurcBalance ?? "500.0000000";

      const vaults: Array<(typeof FAKE_VAULTS.vaults)[number]> = [];
      const recommendedVaultIds: Partial<Record<string, string>> = {};
      if (assets.includes("USDC")) {
        vaults.push(FAKE_VAULTS.vaults[0]);
        recommendedVaultIds.USDC = FAKE_VAULTS.vaults[0].id;
      }
      if (assets.includes("EURC")) {
        vaults.push(FAKE_EURC_VAULT);
        recommendedVaultIds.EURC = FAKE_EURC_VAULT.id;
      }

      await page.route("**/api/v1/vaults", (route) =>
        route.fulfill({
          json: {
            vaults,
            recommendedVaultId: vaults[0]?.id ?? null,
            recommendedVaultIds,
            updatedAt: new Date().toISOString(),
            cached: false,
          },
        })
      );

      const balances: Array<{
        asset_type: string;
        asset_code: string;
        asset_issuer: string;
        balance: string;
      }> = [];
      const usdcIssuer = USDC_ISSUER[DEFAULT_E2E_NETWORK];
      const musdcIssuer = MUSDC_ISSUER[DEFAULT_E2E_NETWORK];
      const eurcIssuer = EURC_ISSUER[DEFAULT_E2E_NETWORK];

      if (trustlines.includes("USDC") && usdcIssuer) {
        balances.push({
          asset_type: "credit_alphanum4",
          asset_code: "USDC",
          asset_issuer: usdcIssuer,
          balance: usdcBalance,
        });
        if (musdcIssuer) {
          balances.push({
            asset_type: "credit_alphanum12",
            asset_code: "MUSDC",
            asset_issuer: musdcIssuer,
            balance: "0.0000000",
          });
        }
      }
      if (trustlines.includes("EURC") && eurcIssuer) {
        balances.push({
          asset_type: "credit_alphanum4",
          asset_code: "EURC",
          asset_issuer: eurcIssuer,
          balance: eurcBalance,
        });
      }

      await page.route(`**/accounts/${TEST_ADDRESS}`, (route) =>
        route.fulfill({ json: { balances } })
      );
    });
  },
});

export { expect };

/**
 * The risk disclosure now gates the wallet connection itself (#720): clicking
 * Connect Wallet shows it first, and accepting is what triggers the actual
 * connect, so this must be called right after clicking Connect Wallet and
 * before asserting any connected state. Checking the box alone doesn't
 * accept it: a separate accept click is required.
 */
export async function acknowledgeRiskDisclosure(page: Page): Promise<void> {
  await page.getByTestId("risk-disclosure-acknowledgement").click();
  await page.getByTestId("risk-disclosure-accept").click();
}

/** Reads the XDRs the mock wallet was asked to sign, in call order. */
export async function getSignedXdrs(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __E2E_SIGNED_XDRS__?: string[] })
        .__E2E_SIGNED_XDRS__ ?? []
  );
}
