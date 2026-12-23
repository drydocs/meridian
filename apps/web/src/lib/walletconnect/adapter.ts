import { APP_NETWORK } from "@meridian/shared";
import {
  PING_TIMEOUT_MS,
  WalletCancelledError,
  withWalletDeadline,
  type WalletAdapter,
  type WalletCallOptions,
} from "../walletErrors";
import {
  getSignClient,
  isWalletConnectConfigured,
  type WalletConnectSignClient,
} from "./client";
import {
  accountFromSession,
  chainIdForNetwork,
  requiredNamespaces,
} from "./stellar";

export const WALLETCONNECT_SESSION_STORAGE_KEY =
  "meridian-walletconnect-session";

function readStoredSessionTopic(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(WALLETCONNECT_SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
}

function clearSessionTopic(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(WALLETCONNECT_SESSION_STORAGE_KEY);
  } catch {
    // Storage unavailable; nothing to clear.
  }
}

function storeSessionTopic(topic: string): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(WALLETCONNECT_SESSION_STORAGE_KEY, topic);
}

export class WalletConnectWallet implements WalletAdapter {
  async isInstalled(): Promise<boolean> {
    return isWalletConnectConfigured();
  }

  async isAuthorized(): Promise<boolean> {
    if (!isWalletConnectConfigured()) return false;
    return readStoredSessionTopic() !== null;
  }

  async connect(options: WalletCallOptions = {}): Promise<string> {
    if (options.signal?.aborted) {
      throw new WalletCancelledError("connect");
    }

    const client = await getSignClient();
    const { uri, approval } = await client.connect({
      requiredNamespaces: requiredNamespaces(APP_NETWORK.network),
    });

    if (uri) {
      options.onPairingUri?.(uri);
    }

    const session = await withWalletDeadline(
      "connect",
      () => approval(),
      options
    );
    const address = accountFromSession(session, APP_NETWORK.network);
    if (!address) {
      throw new Error(
        `WalletConnect session has no account for ${APP_NETWORK.network}`
      );
    }

    storeSessionTopic(session.topic);
    return address;
  }

  async disconnect(): Promise<void> {
    const topic = readStoredSessionTopic();
    clearSessionTopic();
    if (topic === null) return;
    try {
      const client = await getSignClient();
      await client.disconnect?.({
        topic,
        reason: { code: 6000, message: "User disconnected" },
      });
    } catch {
      // The local session is already cleared; a relay error changes nothing.
    }
  }

  async sign(
    xdr: string,
    networkPassphrase: string,
    options: WalletCallOptions = {}
  ): Promise<string> {
    if (networkPassphrase !== APP_NETWORK.passphrase) {
      throw new Error("Network passphrase does not match the app network");
    }

    const topic = readStoredSessionTopic();
    if (topic === null) {
      throw new Error("Wallet is not connected");
    }

    const client = await getSignClient();
    await assertSessionAlive(client, topic, options);

    return withWalletDeadline(
      "sign",
      async () => {
        const result = await client.request({
          topic,
          chainId: chainIdForNetwork(APP_NETWORK.network),
          request: { method: "stellar_signXDR", params: { xdr } },
        });
        if (typeof result?.signedXDR !== "string") {
          throw new Error("WalletConnect returned no signed transaction");
        }
        return result.signedXDR;
      },
      options
    );
  }
}

/**
 * Pings the stored session before a signing request so a dead session fails
 * fast as "not connected" instead of hanging until the sign deadline.
 */
async function assertSessionAlive(
  client: WalletConnectSignClient,
  topic: string,
  options: WalletCallOptions
): Promise<void> {
  await withWalletDeadline("sign", () => client.ping({ topic }), {
    timeoutMs: PING_TIMEOUT_MS,
    signal: options.signal,
  }).catch((err: unknown) => {
    if (err instanceof WalletCancelledError) throw err;
    throw new Error("Wallet is not connected");
  });
}
