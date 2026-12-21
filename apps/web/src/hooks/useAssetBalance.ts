import { useCallback, useEffect, useState } from "react";
import { USDC_ISSUER, EURC_ISSUER } from "@meridian/shared";
import { useWalletStore } from "../store/wallet";
import { fetchBalances } from "../lib/horizonAccount";

export interface UseAssetBalanceResult {
  /** The wallet's spendable balance for the asset, or undefined when unknown. */
  balance: number | undefined;
  /** True when reading the balance from Horizon failed. */
  isError?: boolean;
  /** Re-fetch the balance — call this after a deposit succeeds. */
  refetch: () => void;
}

const ASSET_ISSUERS: Record<string, Record<string, string | undefined>> = {
  USDC: USDC_ISSUER,
  EURC: EURC_ISSUER,
};

/**
 * Returns the issuer for the given asset code on the given network.
 */
export function getAssetIssuer(asset: string, network: string): string | undefined {
  return ASSET_ISSUERS[asset]?.[network];
}

/**
 * Reads the spendable balance for the given asset for the given account from Horizon.
 * Deducts selling liabilities if present. Returns undefined when no issuer is configured
 * for the network.
 * Throws when Horizon returns non-ok or the account cannot be read.
 */
export async function fetchSpendableAssetBalance(
  publicKey: string,
  network: string,
  asset: string
): Promise<number | undefined> {
  const issuer = getAssetIssuer(asset, network);
  if (!issuer) return undefined;

  const account = await fetchBalances(publicKey, network, { missingAsEmpty: true });
  if (!account) {
    throw new Error(`Failed to fetch balance from Horizon for ${publicKey}`);
  }

  const balance = account.balances.find(
    (b) => b.asset_code === asset && b.asset_issuer === issuer
  );

  if (!balance) return 0;

  const rawBalance = parseFloat(balance.balance);
  if (Number.isNaN(rawBalance)) return 0;

  const liabilities = parseFloat(
    (balance as { selling_liabilities?: string }).selling_liabilities ?? "0"
  );
  const sellingLiabilities = Number.isNaN(liabilities) ? 0 : liabilities;

  return Math.max(0, rawBalance - sellingLiabilities);
}

/**
 * Reads the connected wallet's spendable balance for the given asset from Horizon.
 *
 * Returns:
 *   - `balance: undefined` while loading, when no wallet is connected, or on a network/Horizon error.
 *   - `balance: number` (>= 0) spendable balance (net of selling liabilities).
 *   - `isError: true` when Horizon reading fails (for retryable UI).
 *   - `refetch()` to force a fresh Horizon read.
 */
export function useAssetBalance(asset: string): UseAssetBalanceResult {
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
        const spendable = await fetchSpendableAssetBalance(publicKey, network, asset);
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