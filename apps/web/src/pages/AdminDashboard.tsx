import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { APP_NETWORK } from "@meridian/shared";
import { GovernancePanel } from "../components/admin/GovernancePanel";
import { KeeperHealthPanel } from "../components/admin/KeeperHealthPanel";
import { TreasuryPanel } from "../components/admin/TreasuryPanel";
import { VaultStatePanel } from "../components/admin/VaultStatePanel";
import { VaultSelect } from "../components/admin/VaultSelect";
import { AdminActionHistory } from "../components/dashboard/AdminActionHistory";
import { ErrorBoundary } from "../components/ui/ErrorBoundary";
import { useVaults } from "../hooks/useVaults";

function getVaultIdFromUrl(): string | null {
  const params = new URLSearchParams(window.location.search);
  return params.get("vault");
}

// The panel shell for the admin route (#615, #616). Auth is handled entirely
// by AdminLogin, which only renders this once the connected wallet has been
// verified against the vault's live get_admin — this component assumes that
// check has already passed and does not re-gate anything itself.
export function AdminDashboard() {
  const { t } = useTranslation();
  const { data: vaultsData } = useVaults();
  const [urlVaultId, setUrlVaultId] = useState<string>(
    () => getVaultIdFromUrl() ?? ""
  );

  // Sync with URL on popstate (browser back/forward)
  useEffect(() => {
    function handlePopState() {
      setUrlVaultId(getVaultIdFromUrl() ?? "");
    }

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  // Determine selected vault: URL takes priority, then first vault
  const selectedVaultId = (() => {
    if (!vaultsData) return urlVaultId;
    if (urlVaultId && vaultsData.vaults.some((v) => v.id === urlVaultId)) {
      return urlVaultId;
    }
    return vaultsData.vaults[0]?.id ?? urlVaultId;
  })();

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="max-w-4xl mx-auto px-6 py-10 space-y-6 outline-none"
    >
      <h1 className="text-lg font-extrabold text-paper mb-6">
        {t("admin.title")}
      </h1>

      <VaultSelect />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <ErrorBoundary>
          <KeeperHealthPanel />
        </ErrorBoundary>
        <ErrorBoundary>
          <VaultStatePanel admin vaultId={selectedVaultId} />
        </ErrorBoundary>
      </div>

      <ErrorBoundary>
        <GovernancePanel />
      </ErrorBoundary>
      <ErrorBoundary>
        <TreasuryPanel />
      </ErrorBoundary>

      <AdminActionHistory
        vaultId={selectedVaultId}
        network={APP_NETWORK.network}
      />
    </main>
  );
}
