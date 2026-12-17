import { APP_NETWORK } from "@meridian/shared";
import { WalletCancelledError, type WalletAdapter, type WalletCallOptions } from "./wallet";

export interface WalletConnectSession {
  topic: string;
  namespaces: {
    stellar?: {
      accounts?: string[];
      methods?: string[];
      events?: string[];
    };
  };
}

export interface WalletConnectRequestParams {
  topic: string;
  chainId: string;
  request: {
    method: string;
    params: Record<string, unknown>;
  };
}

export interface WalletConnectDisconnectParams {
  topic: string;
  reason: {
    code: number;
    message: string;
  };
}

/**
 * Minimal WalletConnect v2 SignClient interface used by the mobile wallet
 * adapter and injected by Playwright e2e tests via `window.__E2E_WALLETCONNECT__`.
 * Always undefined outside of e2e runs and stripped from production builds.
 */
export interface E2EMockSignClient {
  connect: (params: {
    requiredNamespaces: Record<string, unknown>;
  }) => Promise<{
    uri?: string;
    approval: () => Promise<WalletConnectSession>;
  }>;
  request: <T = unknown>(params: WalletConnectRequestParams) => Promise<T>;
  disconnect: (params: WalletConnectDisconnectParams) => Promise<void>;
  session?: {
    getAll: () => WalletConnectSession[];
  };
}

declare global {
  interface Window {
    __E2E_WALLETCONNECT__?: E2EMockSignClient;
  }
}

export type PairingUriListener = (uri: string | null) => void;

const pairingListeners = new Set<PairingUriListener>();
let currentPairingUri: string | null = null;

function setPairingUri(uri: string | null): void {
  currentPairingUri = uri;
  for (const listener of pairingListeners) {
    listener(uri);
  }
}

export function getPairingUri(): string | null {
  return currentPairingUri;
}

export function subscribePairingUri(listener: PairingUriListener): () => void {
  pairingListeners.add(listener);
  return () => {
    pairingListeners.delete(listener);
  };
}

export function getStellarChainId(): string {
  return APP_NETWORK.network === "testnet"
    ? "stellar:testnet"
    : "stellar:pubnet";
}

function parseAccountEntry(entry: string): {
  chainId: string;
  address: string;
} | null {
  const parts = entry.split(":");
  if (parts.length !== 3 || parts[0] !== "stellar" || !parts[2]) return null;
  return { chainId: `${parts[0]}:${parts[1]}`, address: parts[2] };
}

/**
 * Returns the WalletConnect v2 SignClient. In non-production builds, returns
 * `window.__E2E_WALLETCONNECT__` when present so Playwright tests can drive
 * the mobile wallet flow without a real relay or phone wallet.
 */
export async function getSignClient(): Promise<E2EMockSignClient> {
  if (
    !import.meta.env.PROD &&
    typeof window !== "undefined" &&
    window.__E2E_WALLETCONNECT__
  ) {
    return window.__E2E_WALLETCONNECT__;
  }
  throw new Error("WalletConnect is not configured");
}

function awaitWithSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new WalletCancelledError("connect"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new WalletCancelledError("connect"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

export class WalletConnectWallet implements WalletAdapter {
  private activeSession: WalletConnectSession | null = null;
  private activeChainId: string = getStellarChainId();
  private activeAddress: string | null = null;

  async isInstalled(): Promise<boolean> {
    return true;
  }

  async isAuthorized(): Promise<boolean> {
    return this.activeSession !== null && this.activeAddress !== null;
  }

  async connect(options?: WalletCallOptions): Promise<string> {
    const client = await getSignClient();
    const chainId = getStellarChainId();
    const { uri, approval } = await client.connect({
      requiredNamespaces: {
        stellar: {
          methods: ["stellar_signXDR"],
          chains: [chainId],
          events: [],
        },
      },
    });

    if (uri) {
      setPairingUri(uri);
    }

    try {
      const session = await awaitWithSignal(approval(), options?.signal);
      const firstAccount = session.namespaces.stellar?.accounts?.[0];
      const parsed = firstAccount ? parseAccountEntry(firstAccount) : null;
      if (!parsed) {
        throw new Error("WalletConnect session did not include a Stellar account");
      }
      this.activeSession = session;
      this.activeChainId = parsed.chainId;
      this.activeAddress = parsed.address;
      return parsed.address;
    } finally {
      setPairingUri(null);
    }
  }

  async sign(xdr: string): Promise<string> {
    if (!this.activeSession) {
      throw new Error("WalletConnect session is not active");
    }
    const client = await getSignClient();
    const result = await client.request<{ signedXDR?: string } | string>({
      topic: this.activeSession.topic,
      chainId: this.activeChainId,
      request: {
        method: "stellar_signXDR",
        params: { xdr },
      },
    });
    if (typeof result === "string") return result;
    if (result && typeof result.signedXDR === "string") {
      return result.signedXDR;
    }
    throw new Error("WalletConnect did not return a signed XDR");
  }

  async disconnect(): Promise<void> {
    const session = this.activeSession;
    this.activeSession = null;
    this.activeAddress = null;
    if (!session) return;
    try {
      const client = await getSignClient();
      await client.disconnect({
        topic: session.topic,
        reason: { code: 6000, message: "User disconnected" },
      });
    } catch {
      // Ignore disconnect transport errors after local state is cleared
    }
  }

  async getAddress(): Promise<string | null> {
    return this.activeAddress;
  }

  async getNetwork(): Promise<string | null> {
    if (!this.activeSession) return null;
    return this.activeChainId === "stellar:testnet" ? "testnet" : "mainnet";
  }
}
