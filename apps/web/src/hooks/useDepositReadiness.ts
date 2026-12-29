import { useCallback, useEffect, useState } from "react";
import { APP_NETWORK, MUSDC_ISSUER, USDC_ISSUER } from "@meridian/shared";
import { useWalletStore } from "../store/wallet";
import { fetchBalances, type HorizonAccount } from "../lib/horizonAccount";

export const BASE_RESERVE_XLM = 0.5;
export const MIN_XLM_ABOVE_RESERVE = 1;

export type ReadinessFetchStatus = "idle" | "loading" | "ready" | "error";

export type ReadinessItemKey =
  | "usdcBalance"
  | "usdcTrustline"
  | "musdcTrustline"
  | "xlmFees"
  | "riskDisclosure";

export function formatReadinessNumber(value: number): string {
  if (Number.isInteger(value)) return value.toString();
  return parseFloat(value.toFixed(4)).toString();
}

export function getBlockingReadinessItems(
  status: ReadinessFetchStatus,
  data: DepositReadinessData | undefined,
  riskDisclosureAccepted: boolean
): ReadinessItemKey[] {
  const blocking: ReadinessItemKey[] = [];
  if (status === "ready" && data) {
    if (data.usdc.availableBalance <= 0) blocking.push("usdcBalance");
    if (!data.usdc.hasTrustline) blocking.push("usdcTrustline");
    if (!data.musdc.hasTrustline) blocking.push("musdcTrustline");
    if (!data.xlm.isReady) blocking.push("xlmFees");
  }
  if (!riskDisclosureAccepted) {
    blocking.push("riskDisclosure");
  }
  return blocking;
}

export interface DepositReadinessData {
  usdc: {
    hasTrustline: boolean;
    heldBalance: number;
    sellingLiabilities: number;
    availableBalance: number;
  };
  musdc: {
    hasTrustline: boolean;
  };
  xlm: {
    balance: number;
    reserve: number;
    availableForFees: number;
    isReady: boolean;
    needed: number;
  };
}

export interface UseDepositReadinessResult {
  status: ReadinessFetchStatus;
  data: DepositReadinessData | undefined;
  refetch: () => void;
}

export function parseDepositReadiness(
  account: HorizonAccount,
  network: string
): DepositReadinessData {
  const usdcIssuer = USDC_ISSUER[network];
  const musdcIssuer = MUSDC_ISSUER[network];

  const usdcEntry = usdcIssuer
    ? account.balances.find(
        (b) => b.asset_code === "USDC" && b.asset_issuer === usdcIssuer
      )
    : undefined;
  const hasUsdcTrustline = !usdcIssuer || Boolean(usdcEntry);

  const rawUsdc = usdcEntry ? parseFloat(usdcEntry.balance) : 0;
  const heldBalance = Number.isNaN(rawUsdc) ? 0 : Math.max(0, rawUsdc);

  const rawUsdcLiabilities = usdcEntry
    ? parseFloat(usdcEntry.selling_liabilities ?? "0")
    : 0;
  const sellingLiabilities = Number.isNaN(rawUsdcLiabilities)
    ? 0
    : Math.max(0, rawUsdcLiabilities);

  const availableBalance = Math.max(0, heldBalance - sellingLiabilities);

  const musdcEntry = musdcIssuer
    ? account.balances.find(
        (b) => b.asset_code === "MUSDC" && b.asset_issuer === musdcIssuer
      )
    : undefined;
  const hasMusdcTrustline = !musdcIssuer || Boolean(musdcEntry);

  const nativeEntry = account.balances.find((b) => b.asset_type === "native");
  const rawXlm = nativeEntry ? parseFloat(nativeEntry.balance) : 0;
  const xlmBalance = Number.isNaN(rawXlm) ? 0 : Math.max(0, rawXlm);

  const rawXlmLiabilities = nativeEntry
    ? parseFloat(nativeEntry.selling_liabilities ?? "0")
    : 0;
  const xlmSellingLiabilities = Number.isNaN(rawXlmLiabilities)
    ? 0
    : Math.max(0, rawXlmLiabilities);

  const subentryCount = account.subentry_count ?? 0;
  const numSponsoring = account.num_sponsoring ?? 0;
  const numSponsored = account.num_sponsored ?? 0;
  const reserve =
    Math.max(0, 2 + subentryCount + numSponsoring - numSponsored) *
    BASE_RESERVE_XLM;

  const availableForFees = xlmBalance - xlmSellingLiabilities - reserve;
  const isReady = availableForFees >= MIN_XLM_ABOVE_RESERVE;
  const needed = isReady ? 0 : MIN_XLM_ABOVE_RESERVE - availableForFees;

  return {
    usdc: {
      hasTrustline: hasUsdcTrustline,
      heldBalance,
      sellingLiabilities,
      availableBalance,
    },
    musdc: {
      hasTrustline: hasMusdcTrustline,
    },
    xlm: {
      balance: xlmBalance,
      reserve,
      availableForFees,
      isReady,
      needed,
    },
  };
}

export async function fetchDepositReadiness(
  publicKey: string,
  network: string
): Promise<DepositReadinessData> {
  const account = await fetchBalances(publicKey, network, {
    missingAsEmpty: true,
  });
  if (!account) {
    throw new Error(`Failed to fetch account from Horizon for ${publicKey}`);
  }
  return parseDepositReadiness(account, network);
}

export function useDepositReadiness(): UseDepositReadinessResult {
  const { publicKey } = useWalletStore();
  const network = APP_NETWORK.network;
  const [status, setStatus] = useState<ReadinessFetchStatus>(
    publicKey ? "loading" : "idle"
  );
  const [data, setData] = useState<DepositReadinessData | undefined>(undefined);
  const [nonce, setNonce] = useState(0);

  const refetch = useCallback(() => {
    setNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;

    if (!publicKey) {
      queueMicrotask(() => {
        if (!cancelled) {
          setStatus("idle");
          setData(undefined);
        }
      });
      return () => {
        cancelled = true;
      };
    }

    (async () => {
      try {
        setStatus("loading");
        const readiness = await fetchDepositReadiness(publicKey, network);
        if (cancelled) return;
        setData(readiness);
        setStatus("ready");
      } catch {
        if (!cancelled) {
          setData(undefined);
          setStatus("error");
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [publicKey, network, nonce]);

  return { status, data, refetch };
}
