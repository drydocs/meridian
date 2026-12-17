import { APP_NETWORK } from "@meridian/shared";
import {
  WalletCancelledError,
  withWalletDeadline,
  type WalletAdapter,
  type WalletCallOptions,
} from "../wallet";
import { getSignClient, isWalletConnectConfigured } from "./client";
import { accountFromSession, requiredNamespaces } from "./stellar";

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

  async sign(
    _xdr: string,
    _networkPassphrase: string,
    _options?: WalletCallOptions
  ): Promise<string> {
    throw new Error("WalletConnect signing is not yet implemented");
  }
}
