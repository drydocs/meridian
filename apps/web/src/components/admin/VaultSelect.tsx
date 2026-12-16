import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useVaults } from "../../hooks/useVaults";

interface VaultOption {
  id: string;
  asset: string;
  label: string;
  contractId: string;
}

function getVaultIdFromUrl(): string | null {
  const params = new URLSearchParams(window.location.search);
  return params.get("vault");
}

function setVaultIdInUrl(vaultId: string): void {
  const params = new URLSearchParams(window.location.search);
  params.set("vault", vaultId);
  const newUrl = `${window.location.pathname}?${params.toString()}`;
  window.history.pushState({}, "", newUrl);
}

export function VaultSelect() {
  const { t } = useTranslation();
  const { data } = useVaults();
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

  if (!data || data.vaults.length <= 1) return null;

  // Determine selected vault: URL takes priority, then first vault
  const selectedVaultId = (() => {
    if (urlVaultId && data.vaults.some((v) => v.id === urlVaultId)) {
      return urlVaultId;
    }
    return data.vaults[0].id;
  })();

  const selectedVault =
    data.vaults.find((v) => v.id === selectedVaultId) ?? data.vaults[0];

  const options: VaultOption[] = data.vaults.map((v) => ({
    id: v.id,
    asset: v.asset,
    label: v.label,
    contractId: v.id,
  }));

  function handleChange(event: React.ChangeEvent<HTMLSelectElement>) {
    const newVaultId = event.target.value;
    setVaultIdInUrl(newVaultId);
    setUrlVaultId(newVaultId);
  }

  return (
    <div className="mb-6">
      <label
        htmlFor="vault-select"
        className="block text-sm font-medium text-gray-300 mb-2"
      >
        {t("admin.vaultSelect.label")}
      </label>
      <select
        id="vault-select"
        value={selectedVault.id}
        onChange={handleChange}
        className="w-full md:w-64 rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-paper focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
      >
        {options.map((opt) => (
          <option key={opt.id} value={opt.id}>
            {opt.asset} · {opt.contractId.slice(0, 8)}...
          </option>
        ))}
      </select>
    </div>
  );
}
