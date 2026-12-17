import { USDC_ISSUER, EURC_ISSUER, MUSDC_ISSUER, MEURC_ISSUER } from "@meridian/shared";
import { useWalletStore } from "../store/wallet";
import { api } from "../lib/api";
import { fetchBalances } from "../lib/horizonAccount";
import { useSignAndSubmit } from "./useSignAndSubmit";
import { useToastStore } from "../store/toast";
import { useTranslation } from "react-i18next";
import { mapError } from "../lib/errorMapper";
import { WalletCancelledError } from "../lib/wallet";

const ASSET_ISSUERS: Record<string, Record<string, string | undefined>> = {
  USDC: USDC_ISSUER,
  EURC: EURC_ISSUER,
};

const SHARE_TOKEN_ISSUERS: Record<string, Record<string, string | undefined>> = {
  USDC: MUSDC_ISSUER,
  EURC: MEURC_ISSUER,
};

// A trustline just needs to exist (balance can be 0) to receive that asset,
// unlike hasBlendUsdcBalance which also requires a positive balance.
// Checked proactively before depositing so a first-time depositor's missing
// mUSDC (or EURC) trustline is established silently up front, instead of the
// deposit failing on-chain and the user having to notice and click a
// separate "Add Assets" step.
export async function hasRequiredTrustlines(
  publicKey: string,
  network: string,
  asset: string
): Promise<boolean> {
  const assetIssuer = ASSET_ISSUERS[asset]?.[network];
  const shareTokenIssuer = SHARE_TOKEN_ISSUERS[asset]?.[network];
  try {
    const account = await fetchBalances(publicKey, network);
    if (!account) return true;
    const hasTrustline = (code: string, issuer: string) =>
      account.balances.some(
        (b) => b.asset_code === code && b.asset_issuer === issuer
      );
    const hasAsset = !assetIssuer || hasTrustline(asset, assetIssuer);
    const hasShareToken = !shareTokenIssuer || hasTrustline(`M${asset}`, shareTokenIssuer);
    return hasAsset && hasShareToken;
  } catch {
    return true;
  }
}

export function useTrustlines() {
  const { t } = useTranslation();
  const { publicKey } = useWalletStore();
  const { push } = useToastStore();
  const { signAndSubmit, passphrase } = useSignAndSubmit();

  async function addTrustline(/* asset: string */): Promise<boolean> {
    if (!publicKey || !passphrase) return false;
    try {
      const { xdr } = await api.addTrustline(publicKey);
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
