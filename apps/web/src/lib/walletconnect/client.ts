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
  request<T = unknown>(params: {
    topic: string;
    chainId: StellarChainId;
    request: {
      method: "stellar_signXDR";
      params: { xdr: string };
    };
  }): Promise<T>;
}

export function isWalletConnectConfigured(): boolean {
  const projectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID;
  return typeof projectId === "string" && projectId.trim().length > 0;
}

export async function getSignClient(): Promise<WalletConnectSignClient> {
  if (!isWalletConnectConfigured()) {
    throw new Error("WalletConnect project ID is not configured");
  }
  throw new Error("WalletConnect SignClient is not initialized");
}
