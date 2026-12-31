import { useTranslation } from "react-i18next";
import { useVaults } from "../../hooks/useVaults";
import { useSelectedVaultId } from "../../hooks/useSelectedVaultId";

interface VaultOption {
  id: string;
  asset: string;
  label: string;
  contractId: string;
}

export function VaultSelect() {
  const { t } = useTranslation();
  const { data } = useVaults();
  const [selectedVaultId, selectVault] = useSelectedVaultId(data?.vaults);

  if (!data || data.vaults.length <= 1) return null;

  const options: VaultOption[] = data.vaults.map((v) => ({
    id: v.id,
    asset: v.asset,
    label: v.label,
    contractId: v.id,
  }));

  function handleChange(event: React.ChangeEvent<HTMLSelectElement>) {
    selectVault(event.target.value);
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
        value={selectedVaultId}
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
