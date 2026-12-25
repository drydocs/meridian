import { useCallback, useEffect, useState } from "react";
import { APP_NETWORK, USDC_ISSUER } from "@meridian/shared";
import { useWalletStore } from "../store/wallet";
import { fetchBalances } from "../lib/horizonAccount";

export interface UseUsdcBalanceResult {
  /** The wallet's spendable balance for the selected asset, or undefined when unknown (skip guard). */
  balance: number | undefined;
  /** False only when the Horizon account exists and lacks a trustline for the selected asset. */
  hasTrustline?: boolean;
  /** True when reading the balance from Horizon failed. */
  isError?: boolean;
  /** Re-fetch the balance — call this after a deposit succeeds. */
  refetch: () => void;
}

/**
 * Reads the spendable USDC balance for the given account from Horizon.
 * Deducts selling liabilities if present. Returns undefined when no USDC
 * issuer is configured for the network.
 * Throws when Horizon returns non-ok or the account cannot be read.
 */
export async function fetchSpendableBalance(
  publicKey: string,
  network: string,
  asset: string = "USDC"
): Promise<number | undefined> {
  const result = await fetchAssetAccountState(publicKey, network, asset);
  return result.balance;
}

async function fetchAssetAccountState(
  publicKey: string,
  network: string,
  asset: string
): Promise<{ balance: number | undefined; hasTrustline: boolean | undefined }> {
  const account = await fetchBalances(publicKey, network, {
    missingAsEmpty: true,
  });
  if (!account) {
    throw new Error(`Failed to fetch balance from Horizon for ${publicKey}`);
  }

  const issuer = asset === "EURC" ? EURC_ISSUER[network] : USDC_ISSUER[network];
  if (!issuer) return { balance: undefined, hasTrustline: undefined };
  const entry = account.balances.find(
    (b) => b.asset_code === asset && b.asset_issuer === issuer
  );

  if (!entry) {
    return {
      balance: 0,
      // Only flag missing trustline when the account actually exists on Horizon
      // (has at least one balance entry); 404/unfunded accounts fail open.
      hasTrustline: account.balances.length > 0 ? false : undefined,
    };
  }

  const rawBalance = parseFloat(entry.balance);
  if (Number.isNaN(rawBalance)) return { balance: 0, hasTrustline: true };

  const liabilities = parseFloat(
    (entry as { selling_liabilities?: string }).selling_liabilities ?? "0"
  );
  const sellingLiabilities = Number.isNaN(liabilities) ? 0 : liabilities;

  return {
    balance: Math.max(0, rawBalance - sellingLiabilities),
    hasTrustline: true,
  };
}

/**
 * Reads the connected wallet's spendable USDC balance from Horizon — the same source
 * that `hasRequiredTrustlines` in `useTrustlines` uses for the deposit's
 * trustline check (see #1063).
 *
 * Returns:
 *   - `balance: undefined` while loading, when no wallet is connected, or
 *     on a network/Horizon error.
 *   - `balance: number` (>= 0) spendable USDC (net of selling liabilities).
 *   - `isError: true` when Horizon reading fails (for retryable UI).
 *   - `refetch()` to force a fresh Horizon read.
 */
export function useUsdcBalance(): UseUsdcBalanceResult {
  const { publicKey } = useWalletStore();
  const network = APP_NETWORK.network;
  const [balance, setBalance] = useState<number | undefined>(undefined);
  const [hasTrustline, setHasTrustline] = useState<boolean | undefined>(
    undefined
  );
  const [isError, setIsError] = useState(false);
  const [nonce, setNonce] = useState(0);

  const refetch = useCallback(() => {
    setNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;

    // Reset via microtask so we don't trigger a synchronous setState in
    // the effect body (react-hooks/set-state-in-effect).
    if (!publicKey) {
      queueMicrotask(() => {
        if (!cancelled) {
          setBalance(undefined);
          setHasTrustline(undefined);
          setIsError(false);
        }
      });
      return () => {
        cancelled = true;
      };
    }

    (async () => {
      try {
        setIsError(false);
        const state = await fetchAssetAccountState(publicKey, network, asset);
        if (cancelled) return;
        setBalance(state.balance);
        setHasTrustline(state.hasTrustline);
      } catch {
        if (!cancelled) {
          setBalance(undefined);
          setHasTrustline(undefined);
          setIsError(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [publicKey, network, asset, nonce]);

  return { balance, hasTrustline, isError, refetch };
}
