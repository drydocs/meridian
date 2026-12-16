import { useCallback, useEffect, useState } from "react";
import { USDC_ISSUER, EURC_ISSUER } from "@meridian/shared";
import { useWalletStore } from "../store/wallet";
import { fetchBalances } from "../lib/horizonAccount";

export type SupportedAsset = "USDC" | "EURC";

export interface UseAssetBalanceResult {
  /** The wallet's spendable asset balance, or undefined when unknown (skip guard). */
  balance: number | undefined;
  /** True when reading the balance from Horizon failed. */
  isError?: boolean;
  /** Re-fetch the balance — call this after a deposit succeeds. */
  refetch: () => void;
}

function issuerForAsset(asset: SupportedAsset, network: string): string | undefined {
  switch (asset) {
    case "USDC":
      return USDC_ISSUER[network];
    case "EURC":
      return EURC_ISSUER[network];
  }
}

/**
 * Reads the spendable asset balance for the given account from Horizon.
 * Deducts selling liabilities if present. Returns undefined when no issuer
 * is configured for the network.
 * Throws when Horizon returns non-ok or the account cannot be read.
 */
export async function fetchSpendableBalance(
  publicKey: string,
  network: string,
  asset: SupportedAsset
): Promise<number | undefined> {
  const account = await fetchBalances(publicKey, network, {
    missingAsEmpty: true,
  });
  if (!account) {
    throw new Error(`Failed to fetch balance from Horizon for ${publicKey}`);
  }

  const issuer = issuerForAsset(asset, network);
  if (!issuer) return undefined;
  const assetBalance = account.balances.find(
    (b) => b.asset_code === asset && b.asset_issuer === issuer
  );

  if (!assetBalance) return 0;

  const rawBalance = parseFloat(assetBalance.balance);
  if (Number.isNaN(rawBalance)) return 0;

  const liabilities = parseFloat(
    (assetBalance as { selling_liabilities?: string }).selling_liabilities ?? "0"
  );
  const sellingLiabilities = Number.isNaN(liabilities) ? 0 : liabilities;

  return Math.max(0, rawBalance - sellingLiabilities);
}

/**
 * Reads the connected wallet's spendable asset balance from Horizon — the same source
 * that `hasRequiredTrustlines` in `useTrustlines` uses for the deposit's
 * trustline check (see #1063).
 *
 * Returns:
 *   - `balance: undefined` while loading, when no wallet is connected, or
 *     on a network/Horizon error.
 *   - `balance: number` (>= 0) spendable asset (net of selling liabilities).
 *   - `isError: true` when Horizon reading fails (for retryable UI).
 *   - `refetch()` to force a fresh Horizon read.
 */
export function useAssetBalance(asset: SupportedAsset): UseAssetBalanceResult {
  const { publicKey, network } = useWalletStore();
  const [balance, setBalance] = useState<number | undefined>(undefined);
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
        const spendable = await fetchSpendableBalance(publicKey, network, asset);
        if (cancelled) return;
        setBalance(spendable);
      } catch {
        if (!cancelled) {
          setBalance(undefined);
          setIsError(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [publicKey, network, asset, nonce]);

  return { balance, isError, refetch };
}