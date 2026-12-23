import { test as base, expect, type Page } from "@playwright/test";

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

export const MOCK_WC_URI =
  "wc:e2e-meridian-pairing@2?relay-protocol=irn&symKey=0000000000000000000000000000000000000000000000000000000000000000";

export interface RecordedWalletConnectRequest {
  topic: string;
  chainId: string;
  request: {
    method: string;
    params: Record<string, unknown>;
  };
}

export interface RecordedWalletConnectDisconnect {
  topic: string;
  reason: {
    code: number;
    message: string;
  };
}

export interface MockWalletConnectOptions {
  uri?: string;
  address?: string;
  network?: "mainnet" | "testnet";
  signBehavior?: "approve" | "decline";
}

export interface MockWalletConnectController {
  uri: string;
  approveSession: () => Promise<void>;
  rejectSession: (message?: string) => Promise<void>;
  getRequests: () => Promise<RecordedWalletConnectRequest[]>;
  getDisconnects: () => Promise<RecordedWalletConnectDisconnect[]>;
}

export type ExposedWalletAdapterId = "freighter" | "lobstr" | "xbull";

export interface RecordedSignedXdr {
  walletId: ExposedWalletAdapterId;
  xdr: string;
}

type Fixtures = {
  mockWallet: (opts?: MockWalletOptions) => Promise<void>;
  mockFreighter: (opts?: MockWalletOptions) => Promise<void>;
  mockLobstr: (opts?: MockWalletOptions) => Promise<void>;
  mockXBull: (opts?: MockWalletOptions) => Promise<void>;
  mockWalletConnect: (
    opts?: MockWalletConnectOptions
  ) => Promise<MockWalletConnectController>;
};

async function installAdapterMock(
  page: Page,
  walletId: ExposedWalletAdapterId,
  opts: MockWalletOptions = {}
): Promise<void> {
  const installed = opts.installed ?? true;
  const authorized = opts.authorized ?? true;
  const address = opts.address ?? TEST_ADDRESS;
  const signBehavior = opts.signBehavior ?? "decline";
  const network =
    opts.network === undefined ? DEFAULT_E2E_NETWORK : opts.network;

  await page.addInitScript(
    (init: {
      walletId: ExposedWalletAdapterId;
      installed: boolean;
      authorized: boolean;
      address: string;
      signBehavior: "approve" | "decline";
      network: string | null;
    }) => {
      type MockEntry = {
        installed: boolean;
        authorized: boolean;
        address: string;
        network?: string;
        sign: (xdr: string) => Promise<string>;
      };
      const w = window as unknown as {
        __E2E_MOCK_WALLETS__?: Partial<
          Record<ExposedWalletAdapterId, MockEntry>
        >;
        __E2E_SIGNED_XDRS__?: string[];
        __E2E_ADAPTER_SIGNS__?: Array<{
          walletId: ExposedWalletAdapterId;
          xdr: string;
        }>;
      };
      if (!w.__E2E_SIGNED_XDRS__) w.__E2E_SIGNED_XDRS__ = [];
      if (!w.__E2E_ADAPTER_SIGNS__) w.__E2E_ADAPTER_SIGNS__ = [];
      if (!w.__E2E_MOCK_WALLETS__) w.__E2E_MOCK_WALLETS__ = {};

      const unavailable: MockEntry = {
        installed: false,
        authorized: false,
        address: "",
        sign: async () => {
          throw new Error("Wallet not installed");
        },
      };

      const adapterIds: ExposedWalletAdapterId[] = [
        "freighter",
        "lobstr",
        "xbull",
      ];
      for (const id of adapterIds) {
        if (!w.__E2E_MOCK_WALLETS__[id]) {
          w.__E2E_MOCK_WALLETS__[id] = unavailable;
        }
      }

      const entry: MockEntry = {
        installed: init.installed,
        authorized: init.authorized,
        address: init.address,
        sign: async (xdr: string) => {
          w.__E2E_SIGNED_XDRS__!.push(xdr);
          w.__E2E_ADAPTER_SIGNS__!.push({ walletId: init.walletId, xdr });
          if (init.signBehavior === "decline") {
            throw new Error("User declined access");
          }
          return `MOCK_${init.walletId.toUpperCase()}_SIGNED:${xdr}`;
        },
      };

      // Only Freighter exposes a passive network query; LOBSTR and xBull do not.
      if (init.walletId === "freighter") {
        entry.network = init.network ?? undefined;
      }

      w.__E2E_MOCK_WALLETS__[init.walletId] = entry;
    },
    { walletId, installed, authorized, address, signBehavior, network }
  );
}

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
  mockFreighter: async ({ page }, use) => {
    await use((opts = {}) => installAdapterMock(page, "freighter", opts));
  },
  mockLobstr: async ({ page }, use) => {
    await use((opts = {}) => installAdapterMock(page, "lobstr", opts));
  },
  mockXBull: async ({ page }, use) => {
    await use((opts = {}) => installAdapterMock(page, "xbull", opts));
  },
  mockWalletConnect: async ({ page }, use) => {
    await use(async (opts = {}) => {
      const uri = opts.uri ?? MOCK_WC_URI;
      const address = opts.address ?? TEST_ADDRESS;
      const network = opts.network ?? DEFAULT_E2E_NETWORK;
      const signBehavior = opts.signBehavior ?? "decline";
      const chainId =
        network === "testnet" ? "stellar:testnet" : "stellar:pubnet";

      await page.addInitScript(
        (init: {
          uri: string;
          address: string;
          chainId: string;
          signBehavior: "approve" | "decline";
        }) => {
          type Session = {
            topic: string;
            namespaces: {
              stellar: {
                accounts: string[];
                methods: string[];
                events: string[];
              };
            };
          };
          const w = window as unknown as {
            __E2E_WALLETCONNECT__?: unknown;
            __E2E_WC_STATE__?: {
              requests: Array<{
                topic: string;
                chainId: string;
                request: { method: string; params: Record<string, unknown> };
              }>;
              disconnects: Array<{
                topic: string;
                reason: { code: number; message: string };
              }>;
              approve?: () => void;
              reject?: (message?: string) => void;
              sessions: Session[];
            };
          };

          const state: NonNullable<typeof w.__E2E_WC_STATE__> = {
            requests: [],
            disconnects: [],
            sessions: [],
          };
          w.__E2E_WC_STATE__ = state;

          w.__E2E_WALLETCONNECT__ = {
            connect: async () => {
              const approval = () =>
                new Promise<Session>((resolve, reject) => {
                  state.approve = () => {
                    const session: Session = {
                      topic: "e2e-wc-topic",
                      namespaces: {
                        stellar: {
                          accounts: [`${init.chainId}:${init.address}`],
                          methods: ["stellar_signXDR"],
                          events: [],
                        },
                      },
                    };
                    state.sessions.push(session);
                    resolve(session);
                  };
                  state.reject = (message = "User rejected pairing") => {
                    reject(new Error(message));
                  };
                });
              return { uri: init.uri, approval };
            },
            ping: async () => undefined,
            request: async (params: {
              topic: string;
              chainId: string;
              request: { method: string; params: Record<string, unknown> };
            }) => {
              state.requests.push(params);
              if (init.signBehavior === "decline") {
                throw new Error("User declined access");
              }
              const xdr =
                typeof params.request.params.xdr === "string"
                  ? params.request.params.xdr
                  : "";
              return { signedXDR: `MOCK_WC_SIGNED:${xdr}` };
            },
            disconnect: async (params: {
              topic: string;
              reason: { code: number; message: string };
            }) => {
              state.disconnects.push(params);
              state.sessions = state.sessions.filter(
                (s) => s.topic !== params.topic
              );
            },
          };
        },
        { uri, address, chainId, signBehavior }
      );

      return {
        uri,
        approveSession: async () => {
          await page.evaluate(() => {
            const state = (
              window as unknown as {
                __E2E_WC_STATE__?: { approve?: () => void };
              }
            ).__E2E_WC_STATE__;
            if (!state?.approve) {
              throw new Error(
                "No pending WalletConnect session approval to approve"
              );
            }
            state.approve();
          });
        },
        rejectSession: async (message?: string) => {
          await page.evaluate((msg) => {
            const state = (
              window as unknown as {
                __E2E_WC_STATE__?: { reject?: (m?: string) => void };
              }
            ).__E2E_WC_STATE__;
            if (!state?.reject) {
              throw new Error(
                "No pending WalletConnect session approval to reject"
              );
            }
            state.reject(msg);
          }, message);
        },
        getRequests: async () =>
          page.evaluate(
            () =>
              (
                window as unknown as {
                  __E2E_WC_STATE__?: {
                    requests: RecordedWalletConnectRequest[];
                  };
                }
              ).__E2E_WC_STATE__?.requests ?? []
          ),
        getDisconnects: async () =>
          page.evaluate(
            () =>
              (
                window as unknown as {
                  __E2E_WC_STATE__?: {
                    disconnects: RecordedWalletConnectDisconnect[];
                  };
                }
              ).__E2E_WC_STATE__?.disconnects ?? []
          ),
      };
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

/** Reads the wallet-adapter-attributed signing calls, in call order. */
export async function getAdapterSigns(
  page: Page
): Promise<RecordedSignedXdr[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __E2E_ADAPTER_SIGNS__?: RecordedSignedXdr[] })
        .__E2E_ADAPTER_SIGNS__ ?? []
  );
}
