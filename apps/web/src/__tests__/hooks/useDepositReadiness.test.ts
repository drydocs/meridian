import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { USDC_ISSUER, MUSDC_ISSUER } from "@meridian/shared";
import {
  parseDepositReadiness,
  useDepositReadiness,
} from "../../hooks/useDepositReadiness";
import { fetchBalances } from "../../lib/horizonAccount";
import { useWalletStore } from "../../store/wallet";

vi.mock("../../lib/horizonAccount", () => ({
  fetchBalances: vi.fn(),
}));

const TESTNET_USDC = USDC_ISSUER.testnet;
const TESTNET_MUSDC = MUSDC_ISSUER.testnet;

beforeEach(() => {
  vi.clearAllMocks();
  useWalletStore.setState({
    connected: false,
    publicKey: null,
  });
});

describe("parseDepositReadiness", () => {
  it("marks wallet ready when trustlines, USDC, and XLM above reserve are sufficient", () => {
    const result = parseDepositReadiness(
      {
        subentry_count: 2,
        num_sponsoring: 0,
        num_sponsored: 0,
        balances: [
          { asset_type: "native", balance: "5.0000000" },
          {
            asset_type: "credit_alphanum4",
            asset_code: "USDC",
            asset_issuer: TESTNET_USDC,
            balance: "25.0000000",
            selling_liabilities: "0.0000000",
          },
          {
            asset_type: "credit_alphanum12",
            asset_code: "MUSDC",
            asset_issuer: TESTNET_MUSDC,
            balance: "0.0000000",
          },
        ],
      },
      "testnet"
    );

    expect(result.usdc).toEqual({
      hasTrustline: true,
      heldBalance: 25,
      sellingLiabilities: 0,
      availableBalance: 25,
    });
    expect(result.musdc.hasTrustline).toBe(true);
    expect(result.xlm.reserve).toBe(2);
    expect(result.xlm.availableForFees).toBe(3);
    expect(result.xlm.isReady).toBe(true);
    expect(result.xlm.needed).toBe(0);
  });

  it("computes open sell offers and available USDC from selling_liabilities", () => {
    const result = parseDepositReadiness(
      {
        subentry_count: 2,
        balances: [
          { asset_type: "native", balance: "5.0" },
          {
            asset_type: "credit_alphanum4",
            asset_code: "USDC",
            asset_issuer: TESTNET_USDC,
            balance: "10.0",
            selling_liabilities: "7.0",
          },
        ],
      },
      "testnet"
    );

    expect(result.usdc.heldBalance).toBe(10);
    expect(result.usdc.sellingLiabilities).toBe(7);
    expect(result.usdc.availableBalance).toBe(3);
    // No mUSDC issuer is configured, so no trustline is required for it.
    expect(result.musdc.hasTrustline).toBe(!TESTNET_MUSDC);
  });

  it("computes needed XLM when below 1 XLM above reserve", () => {
    const result = parseDepositReadiness(
      {
        subentry_count: 2,
        balances: [{ asset_type: "native", balance: "2.25" }],
      },
      "testnet"
    );

    expect(result.xlm.reserve).toBe(2);
    expect(result.xlm.availableForFees).toBe(0.25);
    expect(result.xlm.isReady).toBe(false);
    expect(result.xlm.needed).toBe(0.75);
  });
});

describe("useDepositReadiness", () => {
  it("transitions to error on Horizon failure and recovers on refetch", async () => {
    useWalletStore.setState({
      connected: true,
      publicKey: "GABC",
    });

    vi.mocked(fetchBalances).mockRejectedValueOnce(new Error("Horizon down"));

    const { result } = renderHook(() => useDepositReadiness());

    await waitFor(() => {
      expect(result.current.status).toBe("error");
    });
    expect(result.current.data).toBeUndefined();

    vi.mocked(fetchBalances).mockResolvedValueOnce({
      subentry_count: 0,
      balances: [{ asset_type: "native", balance: "10" }],
    });

    act(() => {
      result.current.refetch();
    });

    await waitFor(() => {
      expect(result.current.status).toBe("ready");
    });
    expect(result.current.data?.xlm.isReady).toBe(true);
  });
});
