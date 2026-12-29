/**
 * Tests for apps/web/src/lib/walletconnect/client.ts (#1597).
 *
 * All tests use a fake sign client. No real WalletConnect SDK is loaded and no
 * browser is launched. The acceptance criteria verified here:
 *
 *  - Each of the three events (session_delete, session_expire, session_update)
 *    triggers the described action for the stored topic.
 *  - An event for another topic does nothing.
 *  - The listeners are removed on unsubscribe (counted via the fake client).
 *  - An expired session makes isAuthorized false and removes the stored topic.
 *  - A topic the client no longer lists makes isAuthorized false.
 *  - getAddress and getNetwork return null with no stored session.
 *  - No call reaches client.request.
 */

import { describe, it, expect, beforeEach, vi, type Mock } from "vitest";
import type { SessionTypes } from "@walletconnect/types";

// ---------------------------------------------------------------------------
// Minimal fake sign-client
// ---------------------------------------------------------------------------

interface FakeSessionStore {
  sessions: SessionTypes.Struct[];
  getAll(): SessionTypes.Struct[];
  get(topic: string): SessionTypes.Struct | undefined;
}

type EventHandler = (data: { topic: string }) => void;

function makeFakeClient() {
  const listeners: Record<string, EventHandler[]> = {};
  const request: Mock = vi.fn();

  function on(event: string, handler: EventHandler) {
    listeners[event] = [...(listeners[event] ?? []), handler];
  }

  function off(event: string, handler: EventHandler) {
    listeners[event] = (listeners[event] ?? []).filter((h) => h !== handler);
  }

  function emit(event: string, data: { topic: string }) {
    for (const h of listeners[event] ?? []) h(data);
  }

  function listenerCount(event: string): number {
    return (listeners[event] ?? []).length;
  }

  const sessionStore: FakeSessionStore = {
    sessions: [],
    getAll() {
      return this.sessions;
    },
    get(topic: string) {
      return this.sessions.find((s) => s.topic === topic);
    },
  };

  return { on, off, emit, request, session: sessionStore, listenerCount };
}

// ---------------------------------------------------------------------------
// Module mock setup
// ---------------------------------------------------------------------------

type FakeClient = ReturnType<typeof makeFakeClient>;
let fakeClient: FakeClient;

vi.mock("@walletconnect/sign-client", () => ({
  SignClient: {
    init: vi.fn(),
  },
}));

// We override the lazy singleton by injecting directly into the module.
// The module exports `getSignClient` which returns a cached promise; we
// replace the cached value via a re-import trick.

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSession(
  topic: string,
  expiryOffsetSeconds = 3600,
  network: "pubnet" | "testnet" = "pubnet"
): SessionTypes.Struct {
  const chain = network === "pubnet" ? "stellar:pubnet" : "stellar:testnet";
  const address = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  return {
    topic,
    expiry: Math.floor(Date.now() / 1000) + expiryOffsetSeconds,
    namespaces: {
      stellar: {
        accounts: [`${chain}:${address}`],
        methods: ["stellar_signXDR"],
        events: [],
        chains: [chain],
      },
    },
    // minimal required fields
    relay: { protocol: "irn" },
    peer: {
      publicKey: "peer-key",
      metadata: { name: "", description: "", url: "", icons: [] },
    },
    self: {
      publicKey: "self-key",
      metadata: { name: "", description: "", url: "", icons: [] },
    },
    acknowledged: true,
    controller: "self-key",
    pairingTopic: "pairing-topic",
    requiredNamespaces: {},
    optionalNamespaces: {},
    sessionProperties: undefined,
  } as unknown as SessionTypes.Struct;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("walletconnect/client", () => {
  beforeEach(async () => {
    fakeClient = makeFakeClient();
    // Clear localStorage before each test
    window.localStorage.clear();

    // Wire the fake client into the module by overriding the sign-client init mock
    const { SignClient } = await import("@walletconnect/sign-client");
    vi.mocked(SignClient.init).mockResolvedValue(fakeClient as never);

    // Reset the cached promise in the module so each test gets a fresh client.
    // We do this by re-importing with the mock in place; vitest isolates module
    // state per test file, so clearing the in-module variable requires going
    // through the module's own public API or resetting the module cache.
    vi.resetModules();
  });

  async function getClient() {
    // Re-import after resetting modules to pick up the fresh mock.
    const { getSignClient } = await import("../../lib/walletconnect/client");
    return getSignClient();
  }

  // -------------------------------------------------------------------------
  // accountFromSession
  // -------------------------------------------------------------------------

  describe("accountFromSession", () => {
    it("extracts the public key for mainnet", async () => {
      const { accountFromSession } =
        await import("../../lib/walletconnect/client");
      const session = makeSession("t1", 3600, "pubnet");
      expect(accountFromSession(session, "mainnet")).toBe(
        "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"
      );
    });

    it("returns null when the session has no account for the requested network", async () => {
      const { accountFromSession } =
        await import("../../lib/walletconnect/client");
      const session = makeSession("t1", 3600, "pubnet");
      expect(accountFromSession(session, "testnet")).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // networkForChainId
  // -------------------------------------------------------------------------

  describe("networkForChainId", () => {
    it("maps stellar:pubnet → mainnet", async () => {
      const { networkForChainId } =
        await import("../../lib/walletconnect/client");
      expect(networkForChainId("stellar:pubnet")).toBe("mainnet");
    });

    it("maps stellar:testnet → testnet", async () => {
      const { networkForChainId } =
        await import("../../lib/walletconnect/client");
      expect(networkForChainId("stellar:testnet")).toBe("testnet");
    });

    it("returns null for unknown chain IDs", async () => {
      const { networkForChainId } =
        await import("../../lib/walletconnect/client");
      expect(networkForChainId("eip155:1")).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // isAuthorized
  // -------------------------------------------------------------------------

  describe("isAuthorized", () => {
    it("returns false when no topic is stored", async () => {
      const { isAuthorized } = await import("../../lib/walletconnect/client");
      await getClient(); // ensure fake client is wired
      expect(await isAuthorized()).toBe(false);
    });

    it("returns false when the topic is not in the client's session list", async () => {
      const { isAuthorized, setStoredTopic, getStoredTopic } =
        await import("../../lib/walletconnect/client");
      await getClient();
      setStoredTopic("missing-topic");
      fakeClient.session.sessions = []; // no matching session

      expect(await isAuthorized()).toBe(false);
      expect(getStoredTopic()).toBeNull(); // topic removed
    });

    it("returns false and removes topic when the session is expired", async () => {
      const { isAuthorized, setStoredTopic, getStoredTopic } =
        await import("../../lib/walletconnect/client");
      await getClient();
      const topic = "expired-topic";
      setStoredTopic(topic);
      // expiry = 1 second in the past
      fakeClient.session.sessions = [makeSession(topic, -1)];

      expect(await isAuthorized()).toBe(false);
      expect(getStoredTopic()).toBeNull();
    });

    it("returns true for a valid, non-expired session", async () => {
      const { isAuthorized, setStoredTopic } =
        await import("../../lib/walletconnect/client");
      await getClient();
      const topic = "valid-topic";
      setStoredTopic(topic);
      fakeClient.session.sessions = [makeSession(topic, 3600)];

      expect(await isAuthorized()).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Passive getAddress and getNetwork reads that never call client.request
  // -------------------------------------------------------------------------

  describe("getAddress", () => {
    it("returns null when no session is active", async () => {
      const { getAddress } = await import("../../lib/walletconnect/client");
      await getClient();
      expect(await getAddress()).toBeNull();
      expect(fakeClient.request).not.toHaveBeenCalled();
    });

    it("returns null when no topic is stored even though a session exists", async () => {
      const { getAddress } = await import("../../lib/walletconnect/client");
      await getClient();
      fakeClient.session.sessions = [makeSession("some-topic")];
      // no setStoredTopic call → no stored topic
      expect(await getAddress()).toBeNull();
      expect(fakeClient.request).not.toHaveBeenCalled();
    });
  });

  describe("getNetwork", () => {
    it("returns null when no session is active", async () => {
      const { getNetwork } = await import("../../lib/walletconnect/client");
      await getClient();
      expect(await getNetwork()).toBeNull();
      expect(fakeClient.request).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // subscribeToSession
  // -------------------------------------------------------------------------

  describe("subscribeToSession", () => {
    it("calls onDelete handler for the stored topic on session_delete", async () => {
      const { subscribeToSession, setStoredTopic } =
        await import("../../lib/walletconnect/client");
      await getClient();

      const topic = "my-topic";
      setStoredTopic(topic);

      const onDelete = vi.fn();
      const onExpire = vi.fn();
      const onUpdate = vi.fn();

      await subscribeToSession({ onDelete, onExpire, onUpdate });
      fakeClient.emit("session_delete", { topic });

      expect(onDelete).toHaveBeenCalledOnce();
      expect(onExpire).not.toHaveBeenCalled();
      expect(onUpdate).not.toHaveBeenCalled();
    });

    it("calls onExpire handler for the stored topic on session_expire", async () => {
      const { subscribeToSession, setStoredTopic } =
        await import("../../lib/walletconnect/client");
      await getClient();

      const topic = "my-topic";
      setStoredTopic(topic);

      const onExpire = vi.fn();
      await subscribeToSession({
        onDelete: vi.fn(),
        onExpire,
        onUpdate: vi.fn(),
      });
      fakeClient.emit("session_expire", { topic });

      expect(onExpire).toHaveBeenCalledOnce();
    });

    it("calls onUpdate handler for the stored topic on session_update", async () => {
      const { subscribeToSession, setStoredTopic } =
        await import("../../lib/walletconnect/client");
      await getClient();

      const topic = "my-topic";
      setStoredTopic(topic);

      const onUpdate = vi.fn();
      await subscribeToSession({
        onDelete: vi.fn(),
        onExpire: vi.fn(),
        onUpdate,
      });
      fakeClient.emit("session_update", { topic });

      expect(onUpdate).toHaveBeenCalledOnce();
    });

    it("does nothing for a different topic", async () => {
      const { subscribeToSession, setStoredTopic } =
        await import("../../lib/walletconnect/client");
      await getClient();

      setStoredTopic("my-topic");

      const onDelete = vi.fn();
      const onExpire = vi.fn();
      const onUpdate = vi.fn();

      await subscribeToSession({ onDelete, onExpire, onUpdate });

      fakeClient.emit("session_delete", { topic: "other-topic" });
      fakeClient.emit("session_expire", { topic: "other-topic" });
      fakeClient.emit("session_update", { topic: "other-topic" });

      expect(onDelete).not.toHaveBeenCalled();
      expect(onExpire).not.toHaveBeenCalled();
      expect(onUpdate).not.toHaveBeenCalled();
    });

    it("removes all three listeners when unsubscribe is called", async () => {
      const { subscribeToSession, setStoredTopic } =
        await import("../../lib/walletconnect/client");
      await getClient();
      setStoredTopic("my-topic");

      const unsubscribe = await subscribeToSession({
        onDelete: vi.fn(),
        onExpire: vi.fn(),
        onUpdate: vi.fn(),
      });

      // Three listeners should be registered.
      const beforeDelete = fakeClient.listenerCount("session_delete");
      const beforeExpire = fakeClient.listenerCount("session_expire");
      const beforeUpdate = fakeClient.listenerCount("session_update");
      expect(beforeDelete).toBeGreaterThanOrEqual(1);
      expect(beforeExpire).toBeGreaterThanOrEqual(1);
      expect(beforeUpdate).toBeGreaterThanOrEqual(1);

      unsubscribe();

      expect(fakeClient.listenerCount("session_delete")).toBe(beforeDelete - 1);
      expect(fakeClient.listenerCount("session_expire")).toBe(beforeExpire - 1);
      expect(fakeClient.listenerCount("session_update")).toBe(beforeUpdate - 1);
    });
  });
});
