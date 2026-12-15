import { useState } from "react";
import { useTranslation } from "react-i18next";
import { APP_NETWORK } from "@meridian/shared";
import { useWalletStore } from "../../store/wallet";
import { useToastStore } from "../../store/toast";
import { Notice } from "./Notice";

export function NetworkMismatchBanner() {
  const { t } = useTranslation();
  const { connected, walletNetwork, refreshNetwork } = useWalletStore();
  const { push } = useToastStore();
  const [isRetrying, setIsRetrying] = useState(false);

  if (!connected || walletNetwork === APP_NETWORK.network) return null;

  async function handleRetry() {
    setIsRetrying(true);
    try {
      await refreshNetwork();
    } catch {
      push("error", t("walletConnect.networkCheckFailed"));
    } finally {
      setIsRetrying(false);
    }
  }

  return (
    <Notice
      tone="warning"
      glyph="offset"
      title={t(
        walletNetwork
          ? "walletConnect.networkMismatchTitle"
          : "walletConnect.networkUnknownTitle"
      )}
      role={walletNetwork ? "alert" : "status"}
      testId="network-mismatch-banner"
      actionLabel={
        isRetrying
          ? t("walletConnect.checkingNetwork")
          : t("walletConnect.recheck")
      }
      onAction={() => void handleRetry()}
      actionDisabled={isRetrying}
    >
      {walletNetwork
        ? t("walletConnect.networkMismatch", {
            walletNetwork: t(`walletConnect.networks.${walletNetwork}`),
            appNetwork: t(`walletConnect.networks.${APP_NETWORK.network}`),
          })
        : t("walletConnect.networkUnknown", {
            appNetwork: t(`walletConnect.networks.${APP_NETWORK.network}`),
          })}
    </Notice>
  );
}
