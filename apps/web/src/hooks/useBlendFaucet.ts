import { USDC_ISSUER, type SupportedStablecoin } from "@meridian/shared";
import { fetchBalances } from "../lib/horizonAccount";
import { useSignAndSubmit } from "./useSignAndSubmit";
import { useToastStore } from "../store/toast";
import { useTranslation } from "react-i18next";
import { mapError } from "../lib/errorMapper";
import { WalletCancelledError } from "../lib/wallet";

// Configurable so the faucet can be rotated or disabled without a code
// deploy; falls back to Blend's public testnet faucet.
const BLEND_FAUCET_URL =
  import.meta.env.VITE_BLEND_FAUCET_URL ??
  "https://ewqw4hx7oa.execute-api.us-east-1.amazonaws.com/getAssets";

const BLEND_FAUCET_TIMEOUT_MS = 15_000;

/** The Blend faucet only hands out test USDC. */
export function faucetAvailableFor(
  asset: SupportedStablecoin,
  network: string
): boolean {
  return asset === "USDC" && network === "testnet";
}

// Throws when Horizon can't be read (network error, timeout, a non-OK answer,
// an unreadable body). That is not the same as "the wallet is funded", so it
// is the caller's job to stop and tell the user rather than carry on. An
// account that doesn't exist yet (404) is a successful read and passes
// through unchanged.
export async function hasBlendUsdcBalance(
  publicKey: string,
  network: string
): Promise<boolean> {
  const issuer = USDC_ISSUER[network];
  if (!issuer) return true;
  const account = await fetchBalances(publicKey, network, {
    throwOnError: true,
  });
  if (!account) return true;
  return account.balances.some(
    (b) =>
      b.asset_code === "USDC" &&
      b.asset_issuer === issuer &&
      parseFloat(b.balance) > 0
  );
}

export function useBlendFaucet() {
  const { t } = useTranslation();
  const { push } = useToastStore();
  const { signAndSubmit, passphrase } = useSignAndSubmit();

  // Calls Blend's testnet faucet to fund the wallet with test USDC before the
  // first deposit. Only triggered on testnet when the user has no USDC balance.
  // The faucet is a third-party endpoint outside Meridian's control, so the
  // returned transaction is validated before it is ever shown to Freighter:
  // every operation must credit the caller's own address in a known asset,
  // never debit it or touch anything else.
  async function fundFromBlendFaucet(
    publicKey: string,
    network: string
  ): Promise<boolean> {
    if (!publicKey || !passphrase) return false;
    try {
      push("info", t("vaultActions.fundingWallet"));
      const res = await fetch(`${BLEND_FAUCET_URL}?userId=${publicKey}`, {
        signal: AbortSignal.timeout(BLEND_FAUCET_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`Blend faucet returned ${res.status}`);
      const xdr = await res.text();
      const { assertFaucetPayment } =
        await import("@meridian/stellar-sdk-helpers");
      assertFaucetPayment(xdr, passphrase, network, publicKey);
      await signAndSubmit(xdr);
      push("success", t("vaultActions.walletFunded"));
      return true;
    } catch (err) {
      if (err instanceof WalletCancelledError) return false;
      if (err instanceof Error && err.name === "TimeoutError") {
        push("error", t("vaultActions.faucetTimeout"));
        return false;
      }
      push("error", mapError(err, t, "vaultActions.faucetFailed").message);
      return false;
    }
  }

  return { hasBlendUsdcBalance, fundFromBlendFaucet };
}
