import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiRequestError } from "../../lib/api";
import { reportError } from "../../lib/errorReporter";
import { clearAdminToken, setAdminToken } from "../../lib/adminSession";

vi.mock("../../lib/errorReporter", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../lib/errorReporter")>();
  return { ...actual, reportError: vi.fn() };
});

describe("API error reporting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reports HTTP failures with method, scrubbed path, status, and category", async () => {
    const walletAddress = `G${"A".repeat(55)}`;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: "service unavailable" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        })
      )
    );

    await expect(api.getPositions(walletAddress)).rejects.toBeInstanceOf(
      ApiRequestError
    );

    expect(reportError).toHaveBeenCalledWith(
      expect.any(ApiRequestError),
      expect.objectContaining({
        category: "api",
        api: {
          method: "GET",
          path: "/api/v1/positions/[REDACTED]",
          status: 503,
          category: "http_server_error",
        },
      })
    );
  });

  it("reports request timeouts with a null status and timeout category", async () => {
    const timeoutError = new Error("timed out");
    timeoutError.name = "TimeoutError";
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(timeoutError));

    await expect(api.getVaults()).rejects.toMatchObject({
      context: {
        method: "GET",
        path: "/api/v1/vaults",
        status: null,
        category: "timeout",
      },
    });
  });

  it("reports non-GET methods and client HTTP failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: "invalid request" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        })
      )
    );

    await expect(api.addTrustline("wallet")).rejects.toBeInstanceOf(
      ApiRequestError
    );

    expect(reportError).toHaveBeenCalledWith(
      expect.any(ApiRequestError),
      expect.objectContaining({
        api: {
          method: "POST",
          path: "/api/v1/tx/add-trustline",
          status: 400,
          category: "http_client_error",
        },
      })
    );
  });
});

describe("admin session header", () => {
  function stubFetch(status = 200) {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true }), {
          status,
          headers: { "Content-Type": "application/json" },
        })
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  function sentAuthorization(fetchMock: ReturnType<typeof stubFetch>) {
    const init = (
      fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    )[1];
    return new Headers(init.headers).get("Authorization");
  }

  beforeEach(() => {
    vi.clearAllMocks();
    clearAdminToken();
    setAdminToken("session-token", Math.floor(Date.now() / 1000) + 600);
  });

  it("sends the Bearer token to admin routes", async () => {
    const fetchMock = stubFetch();
    await api.getVaultState();
    expect(sentAuthorization(fetchMock)).toBe("Bearer session-token");
  });

  it("does not send the token to public routes", async () => {
    const fetchMock = stubFetch();
    await api.getPublicVaultState();
    expect(sentAuthorization(fetchMock)).toBeNull();
  });

  it("reads the public history from the vaults route", async () => {
    const fetchMock = stubFetch();
    await api.getPublicAdminHistory("meridian-usdc");
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toContain(
      "/api/v1/vaults?view=history&vaultId=meridian-usdc"
    );
  });

  it("drops the session when an admin route answers 401", async () => {
    stubFetch(401);
    await expect(api.getVaultState()).rejects.toBeInstanceOf(ApiRequestError);

    const fetchMock = stubFetch();
    await api.getVaultState();
    expect(sentAuthorization(fetchMock)).toBeNull();
  });
});

describe("API submit rejection codes (#1648)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps the code and result code the API sent", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: "The transaction failed (invokeHostFunctionTrapped).",
            code: "TX_FAILED",
            resultCode: "invokeHostFunctionTrapped",
          }),
          { status: 422, headers: { "Content-Type": "application/json" } }
        )
      )
    );

    await expect(api.submitTx({ xdr: "SIGNED" })).rejects.toMatchObject({
      code: "TX_FAILED",
      resultCode: "invokeHostFunctionTrapped",
    });
  });

  it("has no code when the API sent none", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: "nope" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        })
      )
    );

    await expect(api.submitTx({ xdr: "SIGNED" })).rejects.toMatchObject({
      code: undefined,
    });
  });
});
