import type SignClient from "@walletconnect/sign-client";

export type WalletConnectSignClient = SignClient;

/**
 * True only when a WalletConnect project id is configured. The id is created
 * in the WalletConnect dashboard and set as `VITE_WALLETCONNECT_PROJECT_ID`;
 * an unset, empty or whitespace-only value counts as not configured.
 */
export function isWalletConnectConfigured(): boolean {
  return projectId() !== "";
}

function projectId(): string {
  const value: unknown = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID;
  return typeof value === "string" ? value.trim() : "";
}

// One client per page. Holding the promise (not the client) is what makes two
// concurrent first calls share a single `SignClient.init`.
let clientPromise: Promise<WalletConnectSignClient> | undefined;

async function createClient(): Promise<WalletConnectSignClient> {
  // Dynamic import: the package stays out of the initial bundle (see
  // `maxInitialJsBytes` in apps/web/bundle-report.json). Never import it, or
  // this module, statically from startup code.
  const mod = await import("@walletconnect/sign-client");
  const Client = mod.SignClient ?? mod.default;

  return Client.init({
    projectId: projectId(),
    metadata: {
      name: "Meridian",
      description: "Earn the best USDC yields on Stellar.",
      url: window.location.origin,
      icons: [
        `${window.location.origin}${import.meta.env.BASE_URL}brand/logo-mark.svg`,
      ],
    },
  });
}

/**
 * Returns the app's WalletConnect sign client, creating it on first use.
 * Every call resolves to the same client. A failed initialisation is not
 * remembered, so the next call tries again. Rejects when no project id is
 * configured; check `isWalletConnectConfigured()` first to avoid that.
 */
export function getSignClient(): Promise<WalletConnectSignClient> {
  if (!isWalletConnectConfigured()) {
    return Promise.reject(
      new Error(
        "WalletConnect is not configured: set VITE_WALLETCONNECT_PROJECT_ID."
      )
    );
  }

  if (clientPromise === undefined) {
    const pending = createClient();
    clientPromise = pending;
    pending.catch(() => {
      if (clientPromise === pending) clientPromise = undefined;
    });
  }
  return clientPromise;
}
