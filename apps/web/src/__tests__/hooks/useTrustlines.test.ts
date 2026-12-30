import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import {
  useTrustlines,
  hasRequiredTrustlines,
} from "../../hooks/useTrustlines";
import { useWalletStore } from "../../store/wallet";
import { useToastStore } from "../../store/toast";
import { USDC_ISSUER, MUSDC_ISSUER, APP_NETWORK } from "@meridian/shared";

const KEY = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
// Pulled from the source of truth rather than hardcoded, so these fixtures
// don't drift out of sync the next time the vault (and its mUSDC issuer) is
// redeployed, as happened with the previous hardcoded value in #514.
const BLEND_TESTNET_USDC_ISSUER = USDC_ISSUER.testnet;
const MUSDC_TESTNET_ISSUER = MUSDC_ISSUER.testnet;

vi.mock("../../lib/wallet", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/wallet")>();
  return {
    ...actual,
    wallet: {
      sign: vi.fn(async () => "SIGNED_XDR"),
      isAuthorized: vi.fn(async () => true),
    },
  };
});

vi.mock("../../lib/api", () => ({
  api: {
    addTrustline: vi.fn(async () => ({ xdr: "TRUSTLINE_XDR" })),
    submitTx: vi.fn(async () => ({ hash: "TX_HASH" })),
  },
}));

vi.mock("react-i18next", () => {
  const translations: Record<string, string> = {
    "vaultActions.assetsAdded": "Vault assets added to wallet",
    "vaultActions.failedAssets": "Failed to add vault assets",
  };
  return {
    useTranslation: () => ({
      t: (key: string) => translations[key] ?? key,
    }),
  };
});

import { api } from "../../lib/api";
import { wallet } from "../../lib/wallet";

function bothTrustlinesHorizonResponse() {
  return new Response(
    JSON.stringify({
      balances: [
        {
          asset_type: "credit_alphanum4",
          asset_code: "USDC",
          asset_issuer: BLEND_TESTNET_USDC_ISSUER,
          balance: "100.0000000",
        },
        {
          asset_type: "credit_alphanum4",
          asset_code: "MUSDC",
          asset_issuer: MUSDC_TESTNET_ISSUER,
          balance: "0.0000000",
        },
      ],
    }),
    { status: 200 }
  );
}

function missingMusdcTrustlineHorizonResponse() {
  return new Response(
    JSON.stringify({
      balances: [
        {
          asset_type: "credit_alphanum4",
          asset_code: "USDC",
          asset_issuer: BLEND_TESTNET_USDC_ISSUER,
          balance: "100.0000000",
        },
      ],
    }),
    { status: 200 }
  );
}

function missingUsdcTrustlineHorizonResponse() {
  return new Response(JSON.stringify({ balances: [] }), { status: 200 });
}

beforeEach(() => {
  useWalletStore.setState({
    publicKey: KEY,
    connected: true,
  });
  useToastStore.setState({ toasts: [] });
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => bothTrustlinesHorizonResponse())
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useTrustlines", () => {
  it("reports both trustlines present when both already exist", async () => {
    const result = await hasRequiredTrustlines(KEY, "testnet", "USDC");
    expect(result).toBe(true);
  });

  it("reports trustlines present even when mUSDC's balance is absent (SEP-41 contract token, no classic trustline)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => missingMusdcTrustlineHorizonResponse())
    );
    const result = await hasRequiredTrustlines(KEY, "testnet", "USDC");
    expect(result).toBe(true);
  });

  it("reports trustlines missing when USDC is absent", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => missingUsdcTrustlineHorizonResponse())
    );
    const result = await hasRequiredTrustlines(KEY, "testnet", "USDC");
    expect(result).toBe(false);
  });

  it("does not report the trustlines as present when the Horizon request fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      })
    );
    await expect(hasRequiredTrustlines(KEY, "testnet", "USDC")).rejects.toThrow(
      "Failed to fetch"
    );
  });

  it("does not report the trustlines as present when the Horizon request times out", async () => {
    const timeout = new Error("The operation timed out");
    timeout.name = "TimeoutError";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw timeout;
      })
    );
    await expect(hasRequiredTrustlines(KEY, "testnet", "USDC")).rejects.toBe(
      timeout
    );
  });

  it.each([429, 500, 503])(
    "does not report the trustlines as present when Horizon answers %i",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("{}", { status }))
      );
      await expect(
        hasRequiredTrustlines(KEY, "testnet", "USDC")
      ).rejects.toThrow(`Horizon returned ${status}`);
    }
  );

  it("does not report the trustlines as present when the response body is not JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () => new Response("<html>bad gateway</html>", { status: 200 })
      )
    );
    await expect(
      hasRequiredTrustlines(KEY, "testnet", "USDC")
    ).rejects.toThrow();
  });

  it("still lets an account that does not exist yet through (404 is a read, not a failure)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 404 }))
    );
    expect(await hasRequiredTrustlines(KEY, "testnet", "USDC")).toBe(true);
  });

  it("reports a missing EURC trustline for a wallet that holds only USDC", async () => {
    expect(await hasRequiredTrustlines(KEY, "testnet", "EURC")).toBe(false);
  });

  it("establishes a missing trustline via addTrustline", async () => {
    const { result } = renderHook(() => useTrustlines());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.addTrustline("USDC");
    });

    expect(ok).toBe(true);
    expect(api.addTrustline).toHaveBeenCalledWith(KEY, "USDC");
    expect(wallet.sign).toHaveBeenCalledWith(
      "TRUSTLINE_XDR",
      APP_NETWORK.passphrase,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(api.submitTx).toHaveBeenCalledWith({ xdr: "SIGNED_XDR" });
    expect(useToastStore.getState().toasts).toContainEqual(
      expect.objectContaining({
        kind: "success",
        message: "Vault assets added to wallet",
      })
    );
  });
});
