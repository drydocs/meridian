import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import {
  useTrustlines,
  hasRequiredTrustlines,
} from "../../hooks/useTrustlines";
import { useWalletStore } from "../../store/wallet";
import { useToastStore } from "../../store/toast";
import { USDC_ISSUER, EURC_ISSUER, MUSDC_ISSUER, APP_NETWORK } from "@meridian/shared";

const KEY = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
// Pulled from the source of truth rather than hardcoded, so these fixtures
// don't drift out of sync the next time the vault (and its mUSDC issuer) is
// redeployed, as happened with the previous hardcoded value in #514.
const BLEND_TESTNET_USDC_ISSUER = USDC_ISSUER.testnet;
const BLEND_TESTNET_EURC_ISSUER = EURC_ISSUER.testnet;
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

function bothUsdcTrustlinesHorizonResponse() {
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

function bothEurcTrustlinesHorizonResponse() {
  return new Response(
    JSON.stringify({
      balances: [
        {
          asset_type: "credit_alphanum4",
          asset_code: "EURC",
          asset_issuer: BLEND_TESTNET_EURC_ISSUER,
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

function missingEurcMusdcTrustlineHorizonResponse() {
  return new Response(
    JSON.stringify({
      balances: [
        {
          asset_type: "credit_alphanum4",
          asset_code: "EURC",
          asset_issuer: BLEND_TESTNET_EURC_ISSUER,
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

function missingEurcTrustlineHorizonResponse() {
  return new Response(JSON.stringify({ balances: [] }), { status: 200 });
}

beforeEach(() => {
  useWalletStore.setState({
    publicKey: KEY,
    connected: true,
    network: "testnet",
  });
  useToastStore.setState({ toasts: [] });
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => bothUsdcTrustlinesHorizonResponse())
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useTrustlines — USDC", () => {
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

  it("establishes a missing trustline via addTrustline with USDC asset", async () => {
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

describe("useTrustlines — EURC", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => bothEurcTrustlinesHorizonResponse())
    );
  });

  it("reports both trustlines present when both already exist", async () => {
    const result = await hasRequiredTrustlines(KEY, "testnet", "EURC");
    expect(result).toBe(true);
  });

  it("reports trustlines present even when mUSDC's balance is absent (SEP-41 contract token, no classic trustline)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => missingEurcMusdcTrustlineHorizonResponse())
    );
    const result = await hasRequiredTrustlines(KEY, "testnet", "EURC");
    expect(result).toBe(true);
  });

  it("reports trustlines missing when EURC is absent", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => missingEurcTrustlineHorizonResponse())
    );
    const result = await hasRequiredTrustlines(KEY, "testnet", "EURC");
    expect(result).toBe(false);
  });

  it("establishes a missing trustline via addTrustline with EURC asset", async () => {
    const { result } = renderHook(() => useTrustlines());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.addTrustline("EURC");
    });

    expect(ok).toBe(true);
    expect(api.addTrustline).toHaveBeenCalledWith(KEY, "EURC");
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