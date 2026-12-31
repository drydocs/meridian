import { useCallback, useEffect, useState } from "react";
import {
  APP_NETWORK,
  EURC_ISSUER,
  USDC_ISSUER,
  type SupportedStablecoin,
} from "@meridian/shared";
import { useWalletStore } from "../store/wallet";
import { fetchBalances } from "../lib/horizonAccount";

export interface UseAssetBalanceResult {
  /** The wallet's spendable balance of the asset, or undefined when unknown (skip guard). */
  balance: number | undefined;
  /** True when reading the balance from Horizon failed. */
  isError?: boolean;
  /** Re-fetch the balance — call this after a deposit succeeds. */
  refetch: () => void;
}

/**
 * Reads the spendable balance of `asset` for the given account from Horizon.
 * Deducts selling liabilities if present. Returns undefined when no issuer
 * is configured for the asset on the network.
 * Throws when Horizon returns non-ok or the account cannot be read.
 */
export async function fetchSpendableBalance(
  publicKey: string,
  network: string,
  asset: SupportedStablecoin
): Promise<number | undefined> {
  const account = await fetchBalances(publicKey, network, {
    missingAsEmpty: true,
  });
  if (!account) {
    throw new Error(`Failed to fetch balance from Horizon for ${publicKey}`);
  }

  const issuers = asset === "EURC" ? EURC_ISSUER : USDC_ISSUER;
  const issuer = issuers[network];
  if (!issuer) return undefined;
  const line = account.balances.find(
    (b) => b.asset_code === asset && b.asset_issuer === issuer
  );

  if (!line) return 0;

  const rawBalance = parseFloat(line.balance);
  if (Number.isNaN(rawBalance)) return 0;

  const liabilities = parseFloat(
    (line as { selling_liabilities?: string }).selling_liabilities ?? "0"
  );
  const sellingLiabilities = Number.isNaN(liabilities) ? 0 : liabilities;

  return Math.max(0, rawBalance - sellingLiabilities);
}

/**
 * Reads the connected wallet's spendable balance of `asset` from Horizon. It uses the same source
 * that `hasRequiredTrustlines` in `useTrustlines` uses for the deposit's
 * trustline check (see #1063).
 *
 * Returns:
 *   - `balance: undefined` while loading, when no wallet is connected, or
 *     on a network/Horizon error.
 *   - `balance: number` (>= 0) spendable amount (net of selling liabilities).
 *   - `isError: true` when Horizon reading fails (for retryable UI).
 *   - `refetch()` to force a fresh Horizon read.
 */
export function useAssetBalance(
  asset: SupportedStablecoin
): UseAssetBalanceResult {
  const { publicKey } = useWalletStore();
  const network = APP_NETWORK.network;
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
        const spendable = await fetchSpendableBalance(
          publicKey,
          network,
          asset
        );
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
