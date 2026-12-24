import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { APP_NETWORK } from "@meridian/shared";
import { useWalletStore } from "../store/wallet";
import { getSelectedWalletId, wallet } from "../lib/wallet";
import { api } from "../lib/api";
import {
  ReviewExpiredError,
  TransactionNotConfirmedError,
  WALLET_DISCONNECTED_ERROR,
} from "../lib/errorMapper";

// A transaction this close to its `maxTime` could expire while the wallet is
// open or while it is submitted, so it is rebuilt instead of signed.
export const EXPIRY_MARGIN_SECONDS = 20;

/**
 * Throws ReviewExpiredError when the transaction's `maxTime` is within the
 * margin, or already past. A transaction with no time limit, or one that
 * cannot be decoded here, passes: the network remains the authority.
 */
async function assertNotNearExpiry(
  xdr: string,
  passphrase: string
): Promise<void> {
  let maxTime: number;
  try {
    // Loaded on demand: the SDK is too large for the initial bundle.
    const { TransactionBuilder } = await import("@stellar/stellar-sdk");
    const tx = TransactionBuilder.fromXDR(xdr, passphrase);
    const bounds =
      "innerTransaction" in tx ? tx.innerTransaction.timeBounds : tx.timeBounds;
    maxTime = Number(bounds?.maxTime ?? 0);
  } catch {
    return;
  }
  if (
    maxTime > 0 &&
    maxTime * 1000 - Date.now() < EXPIRY_MARGIN_SECONDS * 1000
  ) {
    throw new ReviewExpiredError();
  }
}

export function useSignAndSubmit() {
  const { t } = useTranslation();
  const { revalidate } = useWalletStore();
  const [awaitingMobileWallet, setAwaitingMobileWallet] = useState(false);
  // The passphrase is a build-time invariant, not user state. Sourcing it from
  // APP_NETWORK avoids the stale-persisted-network bug (#851) where the store
  // could hold "testnet" on a mainnet build and cause xBull to sign against
  // the wrong network hash.
  const passphrase = APP_NETWORK.passphrase;
  // Tracks the current authorization+sign request so a visible cancel control
  // can abort it. Only the latest request may clear the ref, so a superseded
  // run can't cancel its replacement.
  const controllerRef = useRef<AbortController | null>(null);

  async function signAndSubmit(xdr: string): Promise<string> {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      await assertNotNearExpiry(xdr, passphrase);
      await revalidate(controller.signal);
      if (!useWalletStore.getState().connected) {
        // Throw a stable, locale-independent code instead of the translated
        // `walletConnect.walletDisconnected` string so mapError() can detect the
        // disconnect in every locale.
        throw new Error(WALLET_DISCONNECTED_ERROR);
      }
      if (typeof wallet.getNetwork === "function") {
        const currentNetwork = await wallet.getNetwork();
        // LOBSTR, xBull and Albedo cannot report their network (null), so only
        // a reported, different network blocks signing.
        if (currentNetwork && currentNetwork !== APP_NETWORK.network) {
          throw new Error(
            t("walletConnect.networkMismatch", {
              walletNetwork: currentNetwork,
              appNetwork: APP_NETWORK.network,
              defaultValue: `Wallet network mismatch. Your wallet is on ${currentNetwork}, but Meridian requires ${APP_NETWORK.network}.`,
            })
          );
        }
      }
      // Revalidating the wallet can take a while; check again before it opens.
      await assertNotNearExpiry(xdr, passphrase);
      const isMobileWallet =
        (getSelectedWalletId() as string) === "walletconnect";
      if (isMobileWallet) {
        setAwaitingMobileWallet(true);
      }
      let signedXdr: string;
      try {
        signedXdr = await wallet.sign(xdr, passphrase, {
          signal: controller.signal,
        });
      } catch (err) {
        // A dead WalletConnect session fails the ping with this message. Clear
        // the store so the connect prompt is shown instead of a stale session.
        if (err instanceof Error && err.message === "Wallet is not connected") {
          useWalletStore.getState().disconnect();
        }
        throw err;
      } finally {
        if (isMobileWallet) {
          setAwaitingMobileWallet(false);
        }
      }
      const result = await api.submitTx({ xdr: signedXdr });
      if (result.status === "PENDING" || result.status === "OUTCOME_UNKNOWN") {
        throw new TransactionNotConfirmedError(result.status, result.hash);
      }
      return result.hash;
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }

  // Aborts the authorization check or signature in flight. The wallet SDKs
  // may still resolve later, but that result is ignored and the caller's
  // pending state exits through the rejection.
  function cancelSign() {
    controllerRef.current?.abort();
    controllerRef.current = null;
  }

  return { signAndSubmit, cancelSign, passphrase, awaitingMobileWallet };
}
