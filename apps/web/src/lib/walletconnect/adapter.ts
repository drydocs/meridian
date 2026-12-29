import type SignClient from "@walletconnect/sign-client";
import { APP_NETWORK } from "@meridian/shared";
import {
  PING_TIMEOUT_MS,
  WalletCancelledError,
  withWalletDeadline,
  type WalletAdapter,
  type WalletCallOptions,
} from "../walletErrors";
import {
  clearStoredTopic,
  getSignClient,
  getStoredTopic,
  isAuthorized as hasLiveSession,
  isWalletConnectConfigured,
  setStoredTopic,
  STELLAR_SIGN_METHOD,
} from "./client";
import { accountFromSession, chainIdForNetwork } from "./stellar";

export class WalletConnectWallet implements WalletAdapter {
  async isInstalled(): Promise<boolean> {
    return isWalletConnectConfigured();
  }

  async isAuthorized(): Promise<boolean> {
    if (!isWalletConnectConfigured()) return false;
    return hasLiveSession();
  }

  async connect(options: WalletCallOptions = {}): Promise<string> {
    if (options.signal?.aborted) {
      throw new WalletCancelledError("connect");
    }

    const client = await getSignClient();
    const { uri, approval } = await client.connect({
      requiredNamespaces: {
        stellar: {
          methods: [STELLAR_SIGN_METHOD],
          chains: [chainIdForNetwork(APP_NETWORK.network)],
          events: [],
        },
      },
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

    setStoredTopic(session.topic);
    return address;
  }

  async disconnect(): Promise<void> {
    const topic = getStoredTopic();
    clearStoredTopic();
    if (topic === null) return;
    try {
      const client = await getSignClient();
      await client.disconnect({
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

    const topic = getStoredTopic();
    if (topic === null) {
      throw new Error("Wallet is not connected");
    }

    const client = await getSignClient();
    await assertSessionAlive(client, topic, options);

    return withWalletDeadline(
      "sign",
      async () => {
        const result = await client.request<unknown>({
          topic,
          chainId: chainIdForNetwork(APP_NETWORK.network),
          request: { method: STELLAR_SIGN_METHOD, params: { xdr } },
        });
        const signed = (result as { signedXDR?: unknown } | null)?.signedXDR;
        if (typeof signed !== "string") {
          throw new Error("WalletConnect returned no signed transaction");
        }
        return signed;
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
  client: SignClient,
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
