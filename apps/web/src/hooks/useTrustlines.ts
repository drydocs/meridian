import {
  USDC_ISSUER,
  EURC_ISSUER,
  MUSDC_ISSUER,
  type SupportedStablecoin,
} from "@meridian/shared";
import { useWalletStore } from "../store/wallet";
import { api } from "../lib/api";
import { fetchBalances } from "../lib/horizonAccount";
import { useSignAndSubmit } from "./useSignAndSubmit";
import { useToastStore } from "../store/toast";
import { useTranslation } from "react-i18next";
import { mapError } from "../lib/errorMapper";
import { WalletCancelledError } from "../lib/wallet";

// A trustline just needs to exist (balance can be 0) to receive that asset,
// unlike hasBlendUsdcBalance which also requires a positive balance.
// Checked proactively before depositing so a first-time depositor's missing
// mUSDC (or USDC/EURC) trustline is established silently up front, instead of the
// deposit failing on-chain and the user having to notice and click a
// separate "Add Assets" step.
//
// Throws when Horizon can't be read (network error, timeout, a non-OK answer,
// an unreadable body). That is not the same as "the trustlines exist", so it
// is the caller's job to stop and tell the user rather than carry on. An
// account that doesn't exist yet (404) is a successful read and passes
// through unchanged.
export async function hasRequiredTrustlines(
  publicKey: string,
  network: string,
  asset: SupportedStablecoin
): Promise<boolean> {
  const issuers = asset === "EURC" ? EURC_ISSUER : USDC_ISSUER;
  const assetIssuer = issuers[network];
  const musdcIssuer = MUSDC_ISSUER[network];
  const account = await fetchBalances(publicKey, network, {
    throwOnError: true,
  });
  if (!account) return true;
  const hasTrustline = (code: string, issuer: string) =>
    account.balances.some(
      (b) => b.asset_code === code && b.asset_issuer === issuer
    );
  const hasAsset = !assetIssuer || hasTrustline(asset, assetIssuer);
  const hasMusdc = !musdcIssuer || hasTrustline("MUSDC", musdcIssuer);
  return hasAsset && hasMusdc;
}

export function useTrustlines() {
  const { t } = useTranslation();
  const { publicKey } = useWalletStore();
  const { push } = useToastStore();
  const { signAndSubmit, passphrase } = useSignAndSubmit();

  async function addTrustline(asset: SupportedStablecoin): Promise<boolean> {
    if (!publicKey || !passphrase) return false;
    try {
      const { xdr } = await api.addTrustline(publicKey, asset);
      await signAndSubmit(xdr);
      push("success", t("vaultActions.assetsAdded"));
      return true;
    } catch (err) {
      if (err instanceof WalletCancelledError) return false;
      push("error", mapError(err, t, "vaultActions.failedAssets").message);
      return false;
    }
  }

  return { hasRequiredTrustlines, addTrustline };
}
