import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/api", () => ({
  api: {
    createAdminChallenge: vi.fn(),
    verifyAdminChallenge: vi.fn(),
  },
}));

import { api } from "../../lib/api";
import {
  clearAdminToken,
  getAdminToken,
  loginAsAdmin,
  onAdminSessionChange,
  setAdminToken,
} from "../../lib/adminSession";

const ADDRESS = "GCKFBEIYTKP6RCZNVPH73XL7XFJVSFAKQR4E4XQD4PGGPCCQTVMWXW6D";

beforeEach(() => {
  vi.clearAllMocks();
  clearAdminToken();
});

afterEach(() => vi.useRealTimers());

describe("admin session token", () => {
  it("returns the stored token until it expires", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const now = Math.floor(Date.now() / 1000);
    setAdminToken("token", now + 60);
    expect(getAdminToken()).toBe("token");

    vi.setSystemTime(new Date("2026-01-01T00:01:01Z"));
    expect(getAdminToken()).toBeNull();
  });

  it("notifies listeners when the token is set and cleared", () => {
    const listener = vi.fn();
    const stop = onAdminSessionChange(listener);

    setAdminToken("token", Math.floor(Date.now() / 1000) + 60);
    clearAdminToken();
    expect(listener).toHaveBeenCalledTimes(2);

    // Clearing an already empty session is not a change.
    clearAdminToken();
    expect(listener).toHaveBeenCalledTimes(2);

    stop();
    setAdminToken("token", Math.floor(Date.now() / 1000) + 60);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("loginAsAdmin", () => {
  it("signs the challenge with the wallet and stores the session", async () => {
    const signMessage = vi.fn().mockResolvedValue("signature");
    vi.mocked(api.createAdminChallenge).mockResolvedValue({
      challenge: "challenge-text",
      expiresAt: 1,
    });
    vi.mocked(api.verifyAdminChallenge).mockResolvedValue({
      token: "session-token",
      expiresAt: Math.floor(Date.now() / 1000) + 900,
    });

    await loginAsAdmin(ADDRESS, { signMessage } as never);

    expect(api.createAdminChallenge).toHaveBeenCalledWith(ADDRESS);
    expect(signMessage).toHaveBeenCalledWith("challenge-text");
    expect(api.verifyAdminChallenge).toHaveBeenCalledWith({
      address: ADDRESS,
      challenge: "challenge-text",
      signature: "signature",
    });
    expect(getAdminToken()).toBe("session-token");
  });

  it("refuses a wallet that cannot sign messages before calling the API", async () => {
    await expect(loginAsAdmin(ADDRESS, {} as never)).rejects.toThrow(
      "cannot sign"
    );
    expect(api.createAdminChallenge).not.toHaveBeenCalled();
  });

  it("does not store a session when verification fails", async () => {
    vi.mocked(api.createAdminChallenge).mockResolvedValue({
      challenge: "c",
      expiresAt: 1,
    });
    vi.mocked(api.verifyAdminChallenge).mockRejectedValue(new Error("403"));

    await expect(
      loginAsAdmin(ADDRESS, {
        signMessage: vi.fn().mockResolvedValue("s"),
      } as never)
    ).rejects.toThrow("403");
    expect(getAdminToken()).toBeNull();
  });
});
