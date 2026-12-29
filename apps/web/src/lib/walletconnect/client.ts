/**
 * Thin wrapper around the WalletConnect Sign Client for the Stellar namespace.
 *
 * The Stellar WalletConnect namespace uses CAIP-2 chain IDs of the form
 * "stellar:pubnet" (mainnet) and "stellar:testnet". The signing method is
 * "stellar_signXDR".
 *
 * This module owns session persistence: the topic of the active session is
 * stored in localStorage under WC_TOPIC_KEY so it survives page reloads. The
 * key is written on successful connect and cleared on disconnect or when any
 * of the lifecycle events (session_delete, session_expire) fire for that topic.
 *
 * All sign-client interactions are lazy: the client is created the first time
 * getSignClient() is called, keeping the WalletConnect SDK out of the initial
 * bundle entirely for users who never use this wallet path.
 */

import type SignClient from "@walletconnect/sign-client";
import type { SessionTypes } from "@walletconnect/types";
import { APP_NETWORK } from "@meridian/shared";

// CAIP-2 chain IDs for the Stellar namespace.
export const STELLAR_CHAIN_MAINNET = "stellar:pubnet";
export const STELLAR_CHAIN_TESTNET = "stellar:testnet";

// Signing method defined by the Stellar WalletConnect CAIPs.
export const STELLAR_SIGN_METHOD = "stellar_signXDR";

export const WC_TOPIC_KEY = "meridian-wc-topic";

// Project ID registered at https://cloud.walletconnect.com.
// Injected at build time via Vite; falls back to an empty string so the
// module loads without throwing in environments that don't expose it.
const PROJECT_ID: string =
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_WALLETCONNECT_PROJECT_ID ?? "";

declare global {
  interface Window {
    /** Injected by Playwright e2e runs only; never present in production. */
    __E2E_WALLETCONNECT__?: SignClient;
  }
}

function e2eSignClient(): SignClient | undefined {
  if (!import.meta.env.PROD && typeof window !== "undefined") {
    return window.__E2E_WALLETCONNECT__;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Stored topic helpers
// ---------------------------------------------------------------------------

export function getStoredTopic(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(WC_TOPIC_KEY);
}

export function setStoredTopic(topic: string): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(WC_TOPIC_KEY, topic);
}

export function clearStoredTopic(): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(WC_TOPIC_KEY);
}

// ---------------------------------------------------------------------------
// Chain / address helpers
// ---------------------------------------------------------------------------

/** Maps a Stellar CAIP-2 chain ID to our canonical network string, or null. */
export function networkForChainId(
  chainId: string
): "mainnet" | "testnet" | null {
  if (chainId === STELLAR_CHAIN_MAINNET) return "mainnet";
  if (chainId === STELLAR_CHAIN_TESTNET) return "testnet";
  return null;
}

/**
 * Extracts the Stellar public key from a session for the given network.
 *
 * WalletConnect encodes accounts as CAIP-10: "<chainId>:<address>".
 * Returns null when the session has no account on the requested chain.
 */
export function accountFromSession(
  session: SessionTypes.Struct,
  network: "mainnet" | "testnet"
): string | null {
  const chainId =
    network === "mainnet" ? STELLAR_CHAIN_MAINNET : STELLAR_CHAIN_TESTNET;
  const namespace = session.namespaces["stellar"];
  if (!namespace) return null;
  for (const account of namespace.accounts) {
    // account is "stellar:pubnet:G..." or "stellar:testnet:G..."
    if (account.startsWith(`${chainId}:`)) {
      const address = account.slice(chainId.length + 1);
      if (address) return address;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Lazy sign-client singleton
// ---------------------------------------------------------------------------

let clientPromise: Promise<SignClient> | null = null;

/** Returns the singleton Sign Client, creating it on first call. */
export async function getSignClient(): Promise<SignClient> {
  const mock = e2eSignClient();
  if (mock) return mock;
  if (clientPromise) return clientPromise;
  clientPromise = (async () => {
    const { SignClient: SC } = await import("@walletconnect/sign-client");
    return SC.init({
      projectId: PROJECT_ID,
      metadata: {
        name: "Meridian",
        description: "Meridian USDC Vault",
        url: typeof window !== "undefined" ? window.location.origin : "",
        icons: ["https://meridian.finance/favicon.ico"],
      },
    });
  })();
  return clientPromise;
}

// ---------------------------------------------------------------------------
// Session lifecycle helpers
// ---------------------------------------------------------------------------

/**
 * Finds the active session in the sign client for the stored topic.
 * Returns null when no topic is stored or no session matches.
 */
export async function getActiveSession(): Promise<SessionTypes.Struct | null> {
  const topic = getStoredTopic();
  if (!topic) return null;
  const client = await getSignClient();
  const sessions = client.session.getAll();
  return sessions.find((s: SessionTypes.Struct) => s.topic === topic) ?? null;
}

// ---------------------------------------------------------------------------
// isAuthorized / getAddress / getNetwork (passive, no request to wallet)
// ---------------------------------------------------------------------------

/**
 * Returns true when a session topic is stored, the sign client still lists a
 * session with that topic, and the session expiry (seconds since epoch) is in
 * the future.
 *
 * When any check fails, removes the stored topic and returns false.
 * Never sends a request to the wallet.
 */
export async function isAuthorized(): Promise<boolean> {
  const topic = getStoredTopic();
  if (!topic) return false;
  const session = await getActiveSession();
  if (!session) {
    clearStoredTopic();
    return false;
  }
  // session.expiry is seconds since the epoch.
  if (session.expiry * 1_000 <= Date.now()) {
    clearStoredTopic();
    return false;
  }
  return true;
}

/**
 * Returns the Stellar public key for the active session and the app network,
 * or null when there is no active session.
 * Never sends a request to the wallet.
 */
export async function getAddress(): Promise<string | null> {
  const session = await getActiveSession();
  if (!session) return null;
  return accountFromSession(session, APP_NETWORK.network);
}

/**
 * Returns the canonical network of the active session by inspecting its first
 * chain ID, or null when there is no active session.
 * Never sends a request to the wallet.
 */
export async function getNetwork(): Promise<"mainnet" | "testnet" | null> {
  const session = await getActiveSession();
  if (!session) return null;
  const namespace = session.namespaces["stellar"];
  if (!namespace) return null;
  const chains = namespace.chains ?? [];
  for (const chain of chains) {
    const network = networkForChainId(chain);
    if (network) return network;
  }
  // Fall back to parsing the first account's chain prefix.
  for (const account of namespace.accounts) {
    const parts = account.split(":");
    // "stellar:pubnet:address" gives parts[0]="stellar" and parts[1]="pubnet"
    const chain = parts.slice(0, 2).join(":");
    const network = networkForChainId(chain);
    if (network) return network;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Session event subscription
// ---------------------------------------------------------------------------

export interface SessionHandlers {
  onDelete: (topic: string) => void;
  onExpire: (topic: string) => void;
  onUpdate: (topic: string) => void;
}

/**
 * Registers listeners for session_delete, session_expire and session_update on
 * the sign client, scoped to the currently stored topic. Returns an unsubscribe
 * function that removes all three listeners.
 *
 * Events for topics other than the stored one are silently ignored, so the
 * handlers are safe to call unconditionally.
 */
export async function subscribeToSession(
  handlers: SessionHandlers
): Promise<() => void> {
  const client = await getSignClient();
  const storedTopic = getStoredTopic();

  function onDelete({ topic }: { topic: string }) {
    if (topic !== storedTopic) return;
    handlers.onDelete(topic);
  }

  function onExpire({ topic }: { topic: string }) {
    if (topic !== storedTopic) return;
    handlers.onExpire(topic);
  }

  function onUpdate({ topic }: { topic: string }) {
    if (topic !== storedTopic) return;
    handlers.onUpdate(topic);
  }

  client.on("session_delete", onDelete);
  client.on("session_expire", onExpire);
  client.on("session_update", onUpdate);

  return () => {
    client.off("session_delete", onDelete);
    client.off("session_expire", onExpire);
    client.off("session_update", onUpdate);
  };
}

// ---------------------------------------------------------------------------
// Connect / disconnect
// ---------------------------------------------------------------------------

/**
 * Requests a new WalletConnect session via the QR modal and resolves with the
 * Stellar public key once the user approves the pairing.
 */
export async function connect(): Promise<string> {
  const client = await getSignClient();
  const { WalletConnectModal } = await import("@walletconnect/modal");
  const modal = new WalletConnectModal({ projectId: PROJECT_ID });

  const chain =
    APP_NETWORK.network === "mainnet"
      ? STELLAR_CHAIN_MAINNET
      : STELLAR_CHAIN_TESTNET;

  const { uri, approval } = await client.connect({
    requiredNamespaces: {
      stellar: {
        methods: [STELLAR_SIGN_METHOD],
        chains: [chain],
        events: [],
      },
    },
  });

  if (uri) {
    modal.openModal({ uri });
  }

  let session: SessionTypes.Struct;
  try {
    session = await approval();
  } finally {
    modal.closeModal();
  }

  setStoredTopic(session.topic);
  const address = accountFromSession(session, APP_NETWORK.network);
  if (!address) {
    throw new Error(
      "WalletConnect session does not include a Stellar account for " +
        APP_NETWORK.network
    );
  }
  return address;
}

/**
 * Ends the active session by sending a disconnect request to the wallet, then
 * clears the stored topic. Resolves immediately when no topic is stored.
 */
export async function disconnect(): Promise<void> {
  const topic = getStoredTopic();
  if (!topic) return;
  clearStoredTopic();
  const client = await getSignClient();
  try {
    await client.disconnect({
      topic,
      reason: { code: 6000, message: "User disconnected" },
    });
  } catch {
    // A failed disconnect still leaves the stored topic cleared above.
    // The wallet will time out the session on its own.
  }
}

/** True when a WalletConnect project ID is configured for this build. */
export function isWalletConnectConfigured(): boolean {
  if (e2eSignClient()) return true;
  return typeof PROJECT_ID === "string" && PROJECT_ID.trim().length > 0;
}
