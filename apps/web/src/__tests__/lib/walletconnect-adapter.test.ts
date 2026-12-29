import type SignClient from "@walletconnect/sign-client";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { APP_NETWORK, STELLAR_NETWORKS } from "@meridian/shared";

vi.mock("../../lib/walletconnect/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/walletconnect/client")>()),
  isWalletConnectConfigured: vi.fn(),
  getSignClient: vi.fn(),
}));

import {
  isWalletConnectConfigured,
  getSignClient,
  WC_TOPIC_KEY as WALLETCONNECT_SESSION_STORAGE_KEY,
} from "../../lib/walletconnect/client";
import { WalletConnectWallet } from "../../lib/walletconnect/adapter";
import { chainIdForNetwork } from "../../lib/walletconnect/stellar";
import {
  PING_TIMEOUT_MS,
  WalletCancelledError,
  WalletTimeoutError,
} from "../../lib/wallet";

type WalletConnectSession = {
  topic: string;
  namespaces: Record<string, { accounts: string[] }>;
};

const VALID_ADDRESS =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const OTHER_NETWORK = APP_NETWORK.network === "testnet" ? "mainnet" : "testnet";
const APP_CHAIN_ID = chainIdForNetwork(APP_NETWORK.network);
const OTHER_CHAIN_ID = chainIdForNetwork(OTHER_NETWORK);

function createFakeClient(overrides: Record<string, unknown> = {}): SignClient {
  return {
    connect: vi.fn(),
    ping: vi.fn().mockResolvedValue(undefined),
    request: vi.fn(),
    ...overrides,
  } as unknown as SignClient;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.removeItem(WALLETCONNECT_SESSION_STORAGE_KEY);
});

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.removeItem(WALLETCONNECT_SESSION_STORAGE_KEY);
});

describe("WalletConnectWallet", () => {
  it("isInstalled reflects isWalletConnectConfigured without prompting", async () => {
    const adapter = new WalletConnectWallet();

    vi.mocked(isWalletConnectConfigured).mockReturnValue(false);
    await expect(adapter.isInstalled()).resolves.toBe(false);
    expect(getSignClient).not.toHaveBeenCalled();

    vi.mocked(isWalletConnectConfigured).mockReturnValue(true);
    await expect(adapter.isInstalled()).resolves.toBe(true);
    expect(getSignClient).not.toHaveBeenCalled();
  });

  it("connect calls onPairingUri once before resolving, resolves address, and stores session topic", async () => {
    const events: string[] = [];
    let resolveApproval!: (session: WalletConnectSession) => void;
    const approvalPromise = new Promise<WalletConnectSession>((resolve) => {
      resolveApproval = resolve;
    });

    vi.mocked(getSignClient).mockResolvedValue(
      createFakeClient({
        connect: vi.fn().mockResolvedValue({
          uri: "wc:pair-123@2?relay-protocol=irn&symKey=abc",
          approval: () => approvalPromise,
        }),
      })
    );

    const adapter = new WalletConnectWallet();
    const onPairingUri = vi.fn((uri: string) => {
      events.push(`uri:${uri}`);
    });

    const connectPromise = adapter.connect({ onPairingUri }).then((addr) => {
      events.push(`resolved:${addr}`);
      return addr;
    });

    // Wait a microtask for client.connect to settle and onPairingUri to fire
    await vi.waitFor(() => {
      expect(onPairingUri).toHaveBeenCalledTimes(1);
    });
    expect(onPairingUri).toHaveBeenCalledWith(
      "wc:pair-123@2?relay-protocol=irn&symKey=abc"
    );

    resolveApproval({
      topic: "topic-abc-123",
      namespaces: {
        stellar: {
          accounts: [`${APP_CHAIN_ID}:${VALID_ADDRESS}`],
        },
      },
    });

    await expect(connectPromise).resolves.toBe(VALID_ADDRESS);
    expect(events).toEqual([
      "uri:wc:pair-123@2?relay-protocol=irn&symKey=abc",
      `resolved:${VALID_ADDRESS}`,
    ]);
    expect(window.localStorage.getItem(WALLETCONNECT_SESSION_STORAGE_KEY)).toBe(
      "topic-abc-123"
    );
  });

  it("connect rejects with WalletTimeoutError after deadline and stores no session", async () => {
    vi.useFakeTimers();

    vi.mocked(getSignClient).mockResolvedValue(
      createFakeClient({
        connect: vi.fn().mockResolvedValue({
          uri: "wc:timeout-uri@2",
          approval: () => new Promise<WalletConnectSession>(() => {}),
        }),
      })
    );

    const adapter = new WalletConnectWallet();
    const connectPromise = adapter.connect({ timeoutMs: 500 });
    const expectation =
      expect(connectPromise).rejects.toBeInstanceOf(WalletTimeoutError);

    await vi.advanceTimersByTimeAsync(500);
    await expectation;

    expect(
      window.localStorage.getItem(WALLETCONNECT_SESSION_STORAGE_KEY)
    ).toBeNull();
  });

  it("connect rejects with WalletCancelledError when signal aborts and stores no session", async () => {
    vi.mocked(getSignClient).mockResolvedValue(
      createFakeClient({
        connect: vi.fn().mockResolvedValue({
          uri: "wc:abort-uri@2",
          approval: () => new Promise<WalletConnectSession>(() => {}),
        }),
      })
    );

    const controller = new AbortController();
    const onPairingUri = vi.fn();
    const adapter = new WalletConnectWallet();

    const connectPromise = adapter.connect({
      signal: controller.signal,
      onPairingUri,
    });

    await vi.waitFor(() => {
      expect(onPairingUri).toHaveBeenCalledOnce();
    });

    controller.abort();

    await expect(connectPromise).rejects.toBeInstanceOf(WalletCancelledError);
    expect(
      window.localStorage.getItem(WALLETCONNECT_SESSION_STORAGE_KEY)
    ).toBeNull();
  });

  it("connect rejects when session accounts are only on the other network and stores no session", async () => {
    vi.mocked(getSignClient).mockResolvedValue(
      createFakeClient({
        connect: vi.fn().mockResolvedValue({
          uri: "wc:wrong-net@2",
          approval: async () => ({
            topic: "topic-wrong-net",
            namespaces: {
              stellar: {
                accounts: [`${OTHER_CHAIN_ID}:${VALID_ADDRESS}`],
              },
            },
          }),
        }),
      })
    );

    const adapter = new WalletConnectWallet();
    await expect(adapter.connect()).rejects.toThrow(
      `WalletConnect session has no account for ${APP_NETWORK.network}`
    );
    expect(
      window.localStorage.getItem(WALLETCONNECT_SESSION_STORAGE_KEY)
    ).toBeNull();
  });

  describe("sign", () => {
    const STORED_TOPIC = "topic-session-123";
    const UNSIGNED_XDR = "AAAAAgAAAABunsignedXDR==";
    const SIGNED_XDR = "AAAAAgAAAABsignedXDR==";

    beforeEach(() => {
      window.localStorage.setItem(
        WALLETCONNECT_SESSION_STORAGE_KEY,
        STORED_TOPIC
      );
    });

    it("pings the session, sends one stellar_signXDR request, and resolves signedXDR", async () => {
      const ping = vi.fn().mockResolvedValue(undefined);
      const request = vi.fn().mockResolvedValue({ signedXDR: SIGNED_XDR });
      vi.mocked(getSignClient).mockResolvedValue(
        createFakeClient({ ping, request })
      );

      const adapter = new WalletConnectWallet();
      const result = await adapter.sign(UNSIGNED_XDR, APP_NETWORK.passphrase);

      expect(result).toBe(SIGNED_XDR);
      expect(ping).toHaveBeenCalledTimes(1);
      expect(ping).toHaveBeenCalledWith({ topic: STORED_TOPIC });
      expect(request).toHaveBeenCalledTimes(1);
      expect(request).toHaveBeenCalledWith({
        topic: STORED_TOPIC,
        chainId: APP_CHAIN_ID,
        request: {
          method: "stellar_signXDR",
          params: { xdr: UNSIGNED_XDR },
        },
      });
    });

    it("never calls any RPC method other than stellar_signXDR", async () => {
      const request = vi.fn().mockResolvedValue({ signedXDR: SIGNED_XDR });
      vi.mocked(getSignClient).mockResolvedValue(createFakeClient({ request }));

      const adapter = new WalletConnectWallet();
      await adapter.sign(UNSIGNED_XDR, APP_NETWORK.passphrase);

      expect(request).toHaveBeenCalledTimes(1);
      const methods = request.mock.calls.map((call) => call[0].request.method);
      expect(methods).toEqual(["stellar_signXDR"]);
    });

    it("rejects with WalletTimeoutError when signing times out", async () => {
      vi.useFakeTimers();
      const request = vi.fn().mockImplementation(() => new Promise(() => {}));
      vi.mocked(getSignClient).mockResolvedValue(createFakeClient({ request }));

      const adapter = new WalletConnectWallet();
      const signPromise = adapter.sign(UNSIGNED_XDR, APP_NETWORK.passphrase, {
        timeoutMs: 500,
      });
      const expectation =
        expect(signPromise).rejects.toBeInstanceOf(WalletTimeoutError);

      await vi.advanceTimersByTimeAsync(500);
      await expectation;
    });

    it("rejects with WalletCancelledError when aborted", async () => {
      const request = vi.fn().mockImplementation(() => new Promise(() => {}));
      vi.mocked(getSignClient).mockResolvedValue(createFakeClient({ request }));

      const controller = new AbortController();
      const adapter = new WalletConnectWallet();
      const signPromise = adapter.sign(UNSIGNED_XDR, APP_NETWORK.passphrase, {
        signal: controller.signal,
      });

      await vi.waitFor(() => {
        expect(request).toHaveBeenCalledTimes(1);
      });

      controller.abort();
      await expect(signPromise).rejects.toBeInstanceOf(WalletCancelledError);
    });

    it("rejects with Wallet is not connected when no session is stored and sends no request", async () => {
      window.localStorage.removeItem(WALLETCONNECT_SESSION_STORAGE_KEY);
      const ping = vi.fn();
      const request = vi.fn();
      vi.mocked(getSignClient).mockResolvedValue(
        createFakeClient({ ping, request })
      );

      const adapter = new WalletConnectWallet();
      await expect(
        adapter.sign(UNSIGNED_XDR, APP_NETWORK.passphrase)
      ).rejects.toThrow("Wallet is not connected");
      expect(getSignClient).not.toHaveBeenCalled();
      expect(ping).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    });

    it("rejects when the result has no signedXDR string after sending one request", async () => {
      const request = vi.fn().mockResolvedValue({});
      vi.mocked(getSignClient).mockResolvedValue(createFakeClient({ request }));

      const adapter = new WalletConnectWallet();
      await expect(
        adapter.sign(UNSIGNED_XDR, APP_NETWORK.passphrase)
      ).rejects.toThrow();
      expect(request).toHaveBeenCalledTimes(1);
    });

    it("rejects on network passphrase mismatch without sending a request", async () => {
      const ping = vi.fn();
      const request = vi.fn();
      vi.mocked(getSignClient).mockResolvedValue(
        createFakeClient({ ping, request })
      );

      const adapter = new WalletConnectWallet();
      await expect(
        adapter.sign(UNSIGNED_XDR, STELLAR_NETWORKS[OTHER_NETWORK].passphrase)
      ).rejects.toThrow();
      expect(getSignClient).not.toHaveBeenCalled();
      expect(ping).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    });

    it("rejects with Wallet is not connected when ping fails and sends no stellar_signXDR request", async () => {
      const ping = vi.fn().mockRejectedValue(new Error("Session dead"));
      const request = vi.fn();
      vi.mocked(getSignClient).mockResolvedValue(
        createFakeClient({ ping, request })
      );

      const adapter = new WalletConnectWallet();
      await expect(
        adapter.sign(UNSIGNED_XDR, APP_NETWORK.passphrase)
      ).rejects.toThrow("Wallet is not connected");
      expect(ping).toHaveBeenCalledTimes(1);
      expect(request).not.toHaveBeenCalled();
    });

    it("enforces the 5000 ms ping deadline and sends no stellar_signXDR request on ping timeout", async () => {
      vi.useFakeTimers();
      expect(PING_TIMEOUT_MS).toBe(5_000);

      const ping = vi.fn().mockImplementation(() => new Promise(() => {}));
      const request = vi.fn();
      vi.mocked(getSignClient).mockResolvedValue(
        createFakeClient({ ping, request })
      );

      const adapter = new WalletConnectWallet();
      const signPromise = adapter.sign(UNSIGNED_XDR, APP_NETWORK.passphrase);
      const expectation = expect(signPromise).rejects.toThrow(
        "Wallet is not connected"
      );

      await vi.advanceTimersByTimeAsync(PING_TIMEOUT_MS);
      await expectation;
      expect(ping).toHaveBeenCalledTimes(1);
      expect(request).not.toHaveBeenCalled();
    });
  });
});
