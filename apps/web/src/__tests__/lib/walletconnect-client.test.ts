import { beforeEach, describe, expect, it, vi } from "vitest";

const init = vi.fn();

vi.mock("@walletconnect/sign-client", () => ({
  SignClient: { init: (...args: unknown[]) => init(...args) },
}));

// The module keeps its client in module state, so load a fresh copy per test.
async function load() {
  vi.resetModules();
  return import("../../lib/walletconnect/client");
}

describe("isWalletConnectConfigured", () => {
  beforeEach(() => vi.unstubAllEnvs());

  it("is false when the project id is unset", async () => {
    vi.stubEnv("VITE_WALLETCONNECT_PROJECT_ID", undefined as unknown as string);
    const { isWalletConnectConfigured } = await load();
    expect(isWalletConnectConfigured()).toBe(false);
  });

  it.each(["", " ", "   \t\n"])("is false for %j", async (value) => {
    vi.stubEnv("VITE_WALLETCONNECT_PROJECT_ID", value);
    const { isWalletConnectConfigured } = await load();
    expect(isWalletConnectConfigured()).toBe(false);
  });

  it("is true for a non-empty project id", async () => {
    vi.stubEnv("VITE_WALLETCONNECT_PROJECT_ID", "abc123");
    const { isWalletConnectConfigured } = await load();
    expect(isWalletConnectConfigured()).toBe(true);
  });
});

describe("getSignClient", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("VITE_WALLETCONNECT_PROJECT_ID", "  project-id  ");
    init.mockReset();
  });

  it("initialises once for concurrent calls and returns the same client", async () => {
    const client = { name: "client" };
    let resolveInit: (value: unknown) => void = () => {};
    init.mockReturnValue(new Promise((resolve) => (resolveInit = resolve)));
    const { getSignClient } = await load();

    const first = getSignClient();
    const second = getSignClient();
    resolveInit(client);

    expect(await first).toBe(client);
    expect(await second).toBe(client);
    expect(init).toHaveBeenCalledTimes(1);
  });

  it("returns the cached client on later calls", async () => {
    const client = { name: "client" };
    init.mockResolvedValue(client);
    const { getSignClient } = await load();

    const first = await getSignClient();
    const later = await getSignClient();

    expect(later).toBe(first);
    expect(init).toHaveBeenCalledTimes(1);
  });

  it("passes the trimmed project id and the app metadata", async () => {
    init.mockResolvedValue({});
    const { getSignClient } = await load();

    await getSignClient();

    expect(init).toHaveBeenCalledWith({
      projectId: "project-id",
      metadata: {
        name: "Meridian",
        description: expect.any(String),
        url: window.location.origin,
        icons: [
          `${window.location.origin}${import.meta.env.BASE_URL}brand/logo-mark.svg`,
        ],
      },
    });
  });

  it("does not cache a rejected init, so the next call retries", async () => {
    const failure = new Error("relay unreachable");
    const client = { name: "client" };
    init.mockRejectedValueOnce(failure).mockResolvedValueOnce(client);
    const { getSignClient } = await load();

    await expect(getSignClient()).rejects.toBe(failure);
    await expect(getSignClient()).resolves.toBe(client);
    expect(init).toHaveBeenCalledTimes(2);

    // The retry succeeded, so from here on it is cached.
    await expect(getSignClient()).resolves.toBe(client);
    expect(init).toHaveBeenCalledTimes(2);
  });

  it("rejects both concurrent callers when init fails, then retries", async () => {
    const failure = new Error("boom");
    init.mockRejectedValueOnce(failure).mockResolvedValueOnce({ ok: true });
    const { getSignClient } = await load();

    const results = await Promise.allSettled([
      getSignClient(),
      getSignClient(),
    ]);

    expect(results.map((result) => result.status)).toEqual([
      "rejected",
      "rejected",
    ]);
    expect(init).toHaveBeenCalledTimes(1);
    await expect(getSignClient()).resolves.toEqual({ ok: true });
  });

  it("rejects without calling init when no project id is configured", async () => {
    vi.stubEnv("VITE_WALLETCONNECT_PROJECT_ID", "");
    const { getSignClient } = await load();

    await expect(getSignClient()).rejects.toThrow(/not configured/);
    expect(init).not.toHaveBeenCalled();
  });
});
