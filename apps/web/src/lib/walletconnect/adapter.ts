import { APP_NETWORK } from "@meridian/shared";
import {
  PING_TIMEOUT_MS,
  WalletCancelledError,
  withWalletDeadline,
  type WalletAdapter,
  type WalletCallOptions,
} from "../wallet";
import { getSignClient, isWalletConnectConfigured } from "./client";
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

  async connect(options?: WalletCallOptions): Promise<string> {
    if (options?.signal?.aborted) {
      throw new WalletCancelledError("connect");
    }

    const client = await getSignClient();
    const { uri, approval } = await client.connect({
      requiredNamespaces: requiredNamespaces(APP_NETWORK.network),
    });

    if (uri) {
      options?.onPairingUri?.(uri);
    }

    const session = await withWalletDeadline("connect", () => approval(), options);
    const address = accountFromSession(session, APP_NETWORK.network);
    if (!address) {
      throw new Error(
        `WalletConnect session has no account for ${APP_NETWORK.network}`
      );
    }

    storeSessionTopic(session.topic);
    return address;
  }

  async sign(
    xdr: string,
    networkPassphrase: string,
    options?: WalletCallOptions
  ): Promise<string> {
    if (options?.signal?.aborted) {
      throw new WalletCancelledError("sign");
    }

    if (networkPassphrase !== APP_NETWORK.passphrase) {
      throw new Error(
        `Network passphrase mismatch for ${APP_NETWORK.network}`
      );
    }

    const topic = readStoredSessionTopic();
    if (!topic) {
      throw new Error("Wallet is not connected");
    }

    const client = await getSignClient();

    try {
      await withWalletDeadline("sign", () => client.ping({ topic }), {
        signal: options?.signal,
        timeoutMs: PING_TIMEOUT_MS,
      });
    } catch (err) {
      if (err instanceof WalletCancelledError) {
        throw err;
      }
      // eslint-disable-next-line preserve-caught-error
      throw new Error("Wallet is not connected");
    }

    const result = await withWalletDeadline(
      "sign",
      () =>
        client.request<{ signedXDR?: unknown }>({
        topic,
        chainId: chainIdForNetwork(APP_NETWORK.network),
        request: {
          method: "stellar_signXDR",
          params: { xdr },
        },
      }),
      options
    );

    if (
      !result ||
      typeof result.signedXDR !== "string" ||
      result.signedXDR.length === 0
    ) {
      throw new Error("Wallet returned no signed XDR");
    }

    return result.signedXDR;
  }
}
