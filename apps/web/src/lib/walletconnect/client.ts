import type SignClient from "@walletconnect/sign-client";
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

let clientPromise: Promise<WalletConnectSignClient> | null = null;

function e2eSignClient(): WalletConnectSignClient | undefined {
  if (!import.meta.env.PROD && typeof window !== "undefined") {
    return window.__E2E_WALLETCONNECT__;
  }
  return undefined;
}

function resolveProjectId(override?: string): string {
  const raw =
    override !== undefined
      ? override
      : import.meta.env.VITE_WALLETCONNECT_PROJECT_ID;
  return typeof raw === "string" ? raw.trim() : "";
}

/**
 * Reports whether a WalletConnect project ID is configured.
 * Returns false when unset, empty, or whitespace-only.
 */
export function isWalletConnectConfigured(projectId?: string): boolean {
  if (projectId === undefined && e2eSignClient()) return true;
  return resolveProjectId(projectId).length > 0;
}

/**
 * Lazily loads `@walletconnect/sign-client` and returns a singleton initialized
 * SignClient instance. Concurrent calls share the same initialization promise.
 * If initialization rejects, the cached promise is cleared so the next call
 * retries.
 */
export function getSignClient(): Promise<WalletConnectSignClient> {
  const mock = e2eSignClient();
  if (mock) return Promise.resolve(mock);
  if (clientPromise) return clientPromise;

  const projectId = resolveProjectId();
  if (!projectId) {
    return Promise.reject(
      new Error("WalletConnect project ID is not configured")
    );
  }

  const origin =
    typeof window !== "undefined"
      ? window.location.origin
      : "https://usemeridian.vercel.app";

  const pending: Promise<WalletConnectSignClient> = import(
    "@walletconnect/sign-client"
  )
    .then((mod) => {
      const Client = mod.default ?? mod.SignClient;
      return Client.init({
        projectId,
        metadata: {
          name: "Meridian",
          description: "Stablecoin yield on Stellar",
          url: origin,
          icons: [`${origin}/app/favicon-180x180.png`],
        },
      });
    })
    .then((client) => client as unknown as WalletConnectSignClient)
    .catch((err) => {
      if (clientPromise === pending) {
        clientPromise = null;
      }
      throw err;
    });

  clientPromise = pending;
  return pending;
}

/** Clears the cached SignClient promise (for unit tests). */
export function resetSignClientForTesting(): void {
  clientPromise = null;
}
