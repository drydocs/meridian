import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { APP_NETWORK, DEFAULT_SLIPPAGE_BPS } from "@meridian/shared";
import { useWalletStore } from "../store/wallet";
import {
  api,
  type ApiPosition,
  type TransactionQuoteRequest,
} from "../lib/api";
import { useToastStore } from "../store/toast";
import { useSignAndSubmit } from "./useSignAndSubmit";
import { useTrustlines } from "./useTrustlines";
import { useBlendFaucet } from "./useBlendFaucet";
import { usePositionPolling } from "./usePositionPolling";
import { useTranslation } from "react-i18next";
import { moneyToStroops, parseMoneyInput } from "../lib/format";
import { useActivityStore } from "../store/activity";
import { mapError } from "../lib/errorMapper";
import { WalletCancelledError } from "../lib/wallet";
import { useTransactionReviewStore } from "../store/transactionReview";
import { transactionQuoteQueryKey } from "./useTransactionQuote";

async function fetchQuote(
  queryClient: ReturnType<typeof useQueryClient>,
  request: TransactionQuoteRequest
) {
  return queryClient.fetchQuery({
    queryKey: transactionQuoteQueryKey(request),
    queryFn: () => api.quote(request),
    staleTime: 0,
  });
}

export function useVaultActions() {
  const { t, i18n } = useTranslation();
  const { publicKey, network } = useWalletStore();
  const queryClient = useQueryClient();
  const { push } = useToastStore();
  const [isDepositing, setIsDepositing] = useState(false);
  const [isWithdrawing, setIsWithdrawing] = useState(false);
  // True only while the wallet signature is pending, so the UI shows the
  // cancel control at the point where aborting actually helps.
  const [isSigning, setIsSigning] = useState(false);

  const { signAndSubmit, cancelSign, passphrase } = useSignAndSubmit();
  const { hasRequiredTrustlines, addTrustline } = useTrustlines();
  const { hasBlendUsdcBalance, fundFromBlendFaucet } = useBlendFaucet();
  const { startPolling } = usePositionPolling();
  const { addPending, updateActivity } = useActivityStore.getState();

  async function deposit(
    amount: string,
    vaultId: string,
    asset: string,
    riskAcknowledged?: boolean
  ): Promise<boolean> {
    if (!riskAcknowledged) return false;
    if (!publicKey || !passphrase) return false;
    const canonicalAmount = parseMoneyInput(amount, i18n.language);
    if (canonicalAmount === null || canonicalAmount === "") return false;
    setIsDepositing(true);
    const activityId = addPending({
      action: "deposit",
      amount,
      asset,
      vaultId,
      publicKey,
    });
    try {
      // Snapshot the cached positions before any async work so the optimistic
      // update and the poll share a baseline, the same shape as `withdraw`.
      const positionsBefore = queryClient.getQueryData<ApiPosition[]>([
        "positions",
        publicKey,
      ]);
      const matchedBefore = positionsBefore?.find((p) => p.vaultId === vaultId);
      const sharesBefore = matchedBefore?.shares ?? Infinity;
      const depositedBefore = matchedBefore?.deposited ?? 0;
      const depositAmount = parseFloat(canonicalAmount);

      const quoteRequest: TransactionQuoteRequest = {
        action: "deposit",
        walletAddress: publicKey,
        vaultId,
        amount: canonicalAmount,
        slippageBps: DEFAULT_SLIPPAGE_BPS,
      };
      const initialQuote = await fetchQuote(queryClient, quoteRequest);

      // Establish any missing trustline(s) first, silently, before the user
      // has any reason to expect more than one signature — same one-click,
      // two-signature shape as the faucet funding step below.
      const hasTrustlines = await hasRequiredTrustlines(publicKey, network);
      if (!hasTrustlines) {
        const ok = await addTrustline();
        if (!ok) return false;
      }

      // On testnet, automatically fund the wallet from Blend's faucet when the
      // user has no USDC balance.
      if (APP_NETWORK.network === "testnet") {
        const hasFunds = await hasBlendUsdcBalance(publicKey, network);
        if (!hasFunds) {
          const ok = await fundFromBlendFaucet(publicKey, network);
          if (!ok) return false;
        }
      }

      // Simulate and show the result before the wallet is asked to sign.
      const review = await useTransactionReviewStore.getState().review(
        {
          operation: "deposit",
          amount,
          asset,
          minimumReceived: initialQuote.recommendedMinimum,
          slippageBps: DEFAULT_SLIPPAGE_BPS,
          quoteRequest,
        },
        async (slippageBps) => {
          const quote = await fetchQuote(queryClient, {
            ...quoteRequest,
            slippageBps,
          });
          const built = await api.buildDeposit({
            walletAddress: publicKey,
            vaultId,
            amount: canonicalAmount,
            min_shares_out: quote.recommendedMinimum,
            riskAcknowledged: true,
          });
          return { status: "ready", quote, built };
        },
        (err) => mapError(err, t, "vaultActions.depositFailed").message
      );
      if (review.xdr === null) {
        updateActivity(activityId, {
          status: "failed",
          error: review.error ?? t("vaultActions.reviewCancelled"),
        });
        return false;
      }
      const { xdr } = review;
      setIsSigning(true);
      const txHash = await signAndSubmit(xdr);

      updateActivity(activityId, {
        transactionHash: txHash,
        status: "confirmed",
        error: undefined,
      });

      // Without this, the vault panel's TVL/APY keep serving their cached
      // value for up to staleTime (5 min) after a deposit actually lands.
      queryClient.invalidateQueries({ queryKey: ["vaults"] });

      // Optimistically raise the position in-place so the position card
      // reflects the deposit immediately instead of waiting for the async
      // balance/indexer to catch up. Skipped when there is no cached entry,
      // since we won't fabricate a position we never had.
      if (matchedBefore && Number.isFinite(depositAmount)) {
        // A vault share is not one USDC. Once yield accrues the share price
        // rises above 1.0, so `depositAmount` USDC mints fewer than
        // `depositAmount` shares, and crediting the raw amount would overstate
        // the position for the whole optimistic window. Convert through the
        // implied share price (`deposited / shares`). Inside this block
        // `sharesBefore` is a positive share count, so the only case with no
        // price to derive is a position with no prior deposit, which falls
        // back to 1:1.
        const impliedSharePrice =
          depositedBefore > 0 ? depositedBefore / sharesBefore : 1;
        const sharesMinted = depositAmount / impliedSharePrice;

        queryClient.setQueryData(
          ["positions", publicKey],
          (positionsBefore ?? []).map((p) =>
            p === matchedBefore
              ? {
                  ...p,
                  shares: sharesBefore + sharesMinted,
                  deposited: depositedBefore + depositAmount,
                }
              : p
          )
        );
      }

      // Hand off to position polling - it re-checks every 3s, stops once the
      // live share count rises above sharesBefore, and gives up after 30s.
      startPolling(vaultId, sharesBefore, "increase");

      push("success", `${t("vaultActions.deposited")} ${amount} ${asset}`);
      return true;
    } catch (err) {
      const msg = mapError(err, t, "vaultActions.depositFailed").message;
      if (err instanceof WalletCancelledError) {
        updateActivity(activityId, { status: "failed", error: msg });
        return false;
      }
      push("error", msg);
      updateActivity(activityId, { status: "failed", error: msg });
      return false;
    } finally {
      setIsSigning(false);
      setIsDepositing(false);
    }
  }

  /**
   * Withdraws from a vault. In the default "shares" mode `shares` is an mUSDC
   * share count to burn. In "usdc" mode it is the exact USDC amount to receive
   * and the vault works out the shares to burn.
   */
  async function withdraw(
    shares: string,
    vaultId: string,
    asset: string,
    mode: "shares" | "usdc" = "shares"
  ): Promise<boolean> {
    if (!publicKey || !passphrase) return false;
    const exactUsdc = mode === "usdc";
    const canonicalShares = parseMoneyInput(shares, i18n.language);
    if (canonicalShares === null || canonicalShares === "") return false;
    setIsWithdrawing(true);
    const activityId = addPending({
      action: "withdraw",
      amount: shares,
      // A share count is labelled with the share token; an exact USDC amount
      // keeps the vault's own asset.
      asset: exactUsdc ? asset : "mUSDC",
      vaultId,
      publicKey,
    });
    try {
      // Snapshot the current positions before any async work so the optimistic
      // update and poll have a consistent baseline.
      const positionsBefore = queryClient.getQueryData<ApiPosition[]>([
        "positions",
        publicKey,
      ]);
      // Only this vault's position is a valid baseline. Falling back to
      // another vault would price the withdrawal against the wrong cost
      // basis and share count, so a missing match is treated as no baseline,
      // matching the deposit path.
      const matchedBefore = positionsBefore?.find((p) => p.vaultId === vaultId);
      const sharesBefore = matchedBefore?.shares ?? Infinity;
      let withdrawnShares = parseFloat(canonicalShares);

      const quoteRequest: TransactionQuoteRequest = {
        action: exactUsdc ? "withdraw_assets" : "withdraw",
        walletAddress: publicKey,
        vaultId,
        ...(exactUsdc
          ? { assets: canonicalShares }
          : { shares: canonicalShares }),
        slippageBps: DEFAULT_SLIPPAGE_BPS,
      };
      const initialQuote = await fetchQuote(queryClient, quoteRequest);

      // Simulate and show the result before the wallet is asked to sign.
      const review = await useTransactionReviewStore.getState().review(
        {
          operation: exactUsdc ? "withdraw_assets" : "withdraw",
          amount: shares,
          asset,
          minimumReceived: initialQuote.recommendedMinimum,
          slippageBps: DEFAULT_SLIPPAGE_BPS,
          quoteRequest,
        },
        async (slippageBps) => {
          const quote = await fetchQuote(queryClient, {
            ...quoteRequest,
            slippageBps,
          });
          if (quote.availableLiquidity === null) {
            throw new Error("Withdrawal quote did not return available liquidity");
          }
          if (
            quote.isLiquidityExceeded ||
            (quote.grossAssets !== null &&
              moneyToStroops(quote.grossAssets) >
                moneyToStroops(quote.availableLiquidity))
          ) {
            return {
              status: "blocked",
              quote,
              blockedReason: t("vaultActions.onlyWithdrawable", {
                amount: quote.availableLiquidity,
              }),
            };
          }
          if (!exactUsdc) {
            const built = await api.buildWithdraw({
              walletAddress: publicKey,
              vaultId,
              shares: canonicalShares,
              min_usdc_out: quote.recommendedMinimum,
            });
            return { status: "ready", quote, built };
          }
          if (!quote.recommendedMaximum || !quote.expectedShares) {
            throw new Error("Exact withdrawal quote did not return its share cap");
          }
          const built = await api.buildWithdrawAssets({
            walletAddress: publicKey,
            vaultId,
            assets: canonicalShares,
            max_shares_in: quote.recommendedMaximum,
          });
          withdrawnShares = parseFloat(quote.expectedShares);
          return {
            status: "ready",
            quote,
            built: {
              ...built,
              sharesToBurn: quote.expectedShares,
              maxSharesIn: quote.recommendedMaximum,
            },
          };
        },
        (err) => mapError(err, t, "vaultActions.withdrawalFailed").message
      );
      if (review.xdr === null) {
        updateActivity(activityId, {
          status: "failed",
          error: review.error ?? t("vaultActions.reviewCancelled"),
        });
        return false;
      }
      const { xdr } = review;
      setIsSigning(true);
      const txHash = await signAndSubmit(xdr);

      updateActivity(activityId, {
        transactionHash: txHash,
        status: "confirmed",
        error: undefined,
      });

      // Without this, the vault panel's TVL/APY keep serving their cached
      // value for up to staleTime (5 min) after a withdrawal actually lands.
      queryClient.invalidateQueries({ queryKey: ["vaults"] });

      // Optimistic update: partial withdrawal scales the position down in-place
      // so the position card stays visible with an approximate remaining balance.
      // Full withdrawal (or no prior data) clears the cache entirely.
      if (matchedBefore && withdrawnShares < sharesBefore) {
        const remainingRatio = (sharesBefore - withdrawnShares) / sharesBefore;
        queryClient.setQueryData(
          ["positions", publicKey],
          (positionsBefore ?? []).map((p) =>
            p === matchedBefore
              ? {
                  ...p,
                  shares: sharesBefore - withdrawnShares,
                  deposited: p.deposited * remainingRatio,
                }
              : p
          )
        );
      } else {
        queryClient.setQueryData(["positions", publicKey], []);
      }

      // Hand off to position polling - it re-checks every 3s, stops once
      // this withdrawal's live share count drops below sharesBefore, and
      // gives up after 30s.
      startPolling(vaultId, sharesBefore, "decrease");

      push("success", `${t("vaultActions.withdrew")} ${shares} ${asset}`);
      return true;
    } catch (err) {
      const msg = mapError(err, t, "vaultActions.withdrawalFailed").message;
      if (err instanceof WalletCancelledError) {
        updateActivity(activityId, { status: "failed", error: msg });
        return false;
      }
      push("error", msg);
      updateActivity(activityId, { status: "failed", error: msg });
      return false;
    } finally {
      setIsSigning(false);
      setIsWithdrawing(false);
    }
  }

  return {
    deposit,
    withdraw,
    isDepositing,
    isWithdrawing,
    isSigning,
    cancelPending: cancelSign,
  };
}
