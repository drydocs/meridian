import type {
  StellarChainId,
  StellarRequiredNamespaces,
  WalletConnectSessionLike,
} from "./stellar";

export interface WalletConnectSession extends WalletConnectSessionLike {
  topic: string;
}

export interface WalletConnectConnectResult {
  uri?: string;
  approval: () => Promise<WalletConnectSession>;
}

export interface WalletConnectSignClient {
  connect(params: {
    requiredNamespaces: StellarRequiredNamespaces;
  }): Promise<WalletConnectConnectResult>;
  ping(params: { topic: string }): Promise<void>;
  disconnect?(params: {
    topic: string;
    reason: { code: number; message: string };
  }): Promise<void>;
  request(params: {
    topic: string;
    chainId: StellarChainId;
    request: { method: "stellar_signXDR"; params: { xdr: string } };
  }): Promise<{ signedXDR?: unknown }>;
}

declare global {
  interface Window {
    /** Injected by Playwright e2e runs only; never present in production. */
    __E2E_WALLETCONNECT__?: WalletConnectSignClient;
  }
}

function e2eSignClient(): WalletConnectSignClient | undefined {
  if (!import.meta.env.PROD && typeof window !== "undefined") {
    return window.__E2E_WALLETCONNECT__;
  }
  return undefined;
}

export function isWalletConnectConfigured(): boolean {
  if (e2eSignClient()) return true;
  const projectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID;
  return typeof projectId === "string" && projectId.trim().length > 0;
}

export async function getSignClient(): Promise<WalletConnectSignClient> {
  const mock = e2eSignClient();
  if (mock) return mock;
  if (!isWalletConnectConfigured()) {
    throw new Error("WalletConnect project ID is not configured");
  }
  throw new Error("WalletConnect SignClient is not initialized");
}
