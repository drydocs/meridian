import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const initMock = vi.fn();

vi.mock("@walletconnect/sign-client", () => ({
  default: { init: (...args: unknown[]) => initMock(...args) },
  SignClient: { init: (...args: unknown[]) => initMock(...args) },
}));

import {
  getSignClient,
  isWalletConnectConfigured,
  resetSignClientForTesting,
} from "../../lib/walletconnect/client";

describe("WalletConnect sign client loader", () => {
  beforeEach(() => {
    resetSignClientForTesting();
    initMock.mockReset();
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    resetSignClientForTesting();
    vi.unstubAllEnvs();
  });

  it("isWalletConnectConfigured returns false for unset, empty, or whitespace project IDs", () => {
    expect(isWalletConnectConfigured("")).toBe(false);
    expect(isWalletConnectConfigured("   \t\n ")).toBe(false);
    vi.stubEnv("VITE_WALLETCONNECT_PROJECT_ID", "");
    expect(isWalletConnectConfigured()).toBe(false);
    vi.stubEnv("VITE_WALLETCONNECT_PROJECT_ID", "   ");
    expect(isWalletConnectConfigured()).toBe(false);
    vi.stubEnv("VITE_WALLETCONNECT_PROJECT_ID", "wc-project-123");
    expect(isWalletConnectConfigured()).toBe(true);
  });

  it("calls SignClient.init once for concurrent getSignClient() calls and resolves both to the same client", async () => {
    vi.stubEnv("VITE_WALLETCONNECT_PROJECT_ID", "wc-project-123");
    const fakeClient = { session: {} };
    let resolveInit!: (value: unknown) => void;
    let markInitCalled!: () => void;
    const initCalled = new Promise<void>((resolve) => {
      markInitCalled = resolve;
    });
    initMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveInit = resolve;
          markInitCalled();
        })
    );

    const p1 = getSignClient();
    const p2 = getSignClient();

    expect(p1).toBe(p2);
    await initCalled;
    resolveInit(fakeClient);
    const [c1, c2] = await Promise.all([p1, p2]);

    expect(c1).toBe(fakeClient);
    expect(c2).toBe(fakeClient);
    expect(initMock).toHaveBeenCalledTimes(1);
    expect(initMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "wc-project-123",
        metadata: expect.objectContaining({
          name: "Meridian",
          url: window.location.origin,
        }),
      })
    );
  });

  it("does not cache a rejected init and retries on the next call", async () => {
    vi.stubEnv("VITE_WALLETCONNECT_PROJECT_ID", "wc-project-123");
    const fakeClient = { session: { ok: true } };
    initMock
      .mockRejectedValueOnce(new Error("relay unreachable"))
      .mockResolvedValueOnce(fakeClient);

    await expect(getSignClient()).rejects.toThrow("relay unreachable");

    const client = await getSignClient();
    expect(client).toBe(fakeClient);
    expect(initMock).toHaveBeenCalledTimes(2);
  });
});
