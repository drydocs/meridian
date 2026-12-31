import { useTranslation } from "react-i18next";
import { useAdminVaultState, useVaultState } from "../../hooks/useVaultState";
import { VaultPauseControls } from "./VaultPauseControls";
import { PROTOCOL_LABEL } from "../../lib/protocolLabels";
import { formatNumber } from "../../lib/format";
import { useVaults } from "../../hooks/useVaults";

interface VaultStatePanelProps {
  admin?: boolean;
  vaultId?: string;
}

export function VaultStatePanel({
  admin = false,
  vaultId,
}: VaultStatePanelProps) {
  const { t, i18n } = useTranslation();
  const { data: vaultsData } = useVaults();
  const publicQuery = useVaultState(vaultId);
  const adminQuery = useAdminVaultState(vaultId, admin);
  const { data, isLoading, isError, refetch } = admin
    ? adminQuery
    : publicQuery;

  const selectedVault = vaultId
    ? vaultsData?.vaults.find((v) => v.id === vaultId)
    : undefined;

  return (
    <div className="rounded-2xl border border-gray-800 bg-deep overflow-hidden">
      <div className="px-6 pt-5 pb-4 border-b border-gray-800">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <p className="text-sm font-semibold text-paper">
            {t("admin.vaultState.title")}
          </p>
          {selectedVault && (
            <div className="flex items-center gap-4 text-xs text-gray-400 shrink-0">
              <span className="flex items-center gap-1">
                <span className="font-medium text-gray-300">
                  {t("admin.vaultState.asset")}:
                </span>
                <span className="font-semibold text-paper">
                  {selectedVault.asset}
                </span>
              </span>
              <span className="flex items-center gap-1">
                <span className="font-medium text-gray-300">
                  {t("admin.vaultState.contractId")}:
                </span>
                <span className="font-mono text-paper">{selectedVault.id}</span>
              </span>
            </div>
          )}
        </div>
      </div>

      <div className="px-6 py-5">
        {isLoading ? (
          <div className="grid grid-cols-2 gap-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="space-y-2">
                <div className="h-3 w-16 bg-gray-800 rounded animate-pulse" />
                <div className="h-5 w-20 bg-gray-800 rounded animate-pulse" />
              </div>
            ))}
          </div>
        ) : isError || !data ? (
          <div className="rounded-xl border border-amber-800/70 bg-amber-950/20 px-4 py-3.5 flex items-center justify-between gap-3">
            <p className="text-sm text-amber-400">
              {t("admin.vaultState.loadError")}
            </p>
            <button
              onClick={() => void refetch()}
              className="shrink-0 rounded-lg border border-amber-800/70 px-3 py-1.5 text-xs font-medium text-amber-300 hover:border-amber-700 hover:text-amber-200 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:outline-none"
            >
              {t("common.retry")}
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-y-5 gap-x-4">
            <div>
              <p className="text-xs text-gray-400 mb-1">
                {t("admin.vaultState.adapter")}
              </p>
              <p className="text-sm font-semibold text-paper">
                {PROTOCOL_LABEL[data.protocol] ?? data.protocol}
              </p>
            </div>
            <div>
              <p className="text-xs text-gray-400 mb-1">
                {t("admin.vaultState.status")}
              </p>
              <span
                data-testid="vault-state-badge"
                className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  data.paused
                    ? "bg-amber-950/40 text-amber-400 border border-amber-800/70"
                    : "bg-emerald-950/40 text-emerald-400 border border-emerald-800/70"
                }`}
              >
                {t(
                  data.paused
                    ? "admin.vaultState.paused"
                    : "admin.vaultState.active"
                )}
              </span>
            </div>
            <div>
              <p className="text-xs text-gray-400 mb-1">
                {t("admin.vaultState.totalShares")}
              </p>
              <p className="text-sm font-semibold text-paper tabular-nums">
                {formatNumber(data.totalShares, i18n.language, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </p>
            </div>
            <div>
              <p className="text-xs text-gray-400 mb-1">
                {t("admin.vaultState.totalAssets")}
              </p>
              <p className="text-sm font-semibold text-paper tabular-nums">
                {formatNumber(data.totalAssets, i18n.language, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </p>
            </div>
          </div>
        )}
        {data && !isLoading && !isError && selectedVault && (
          <VaultPauseControls
            vaultId={selectedVault.id}
            vaultAsset={selectedVault.asset}
            vaultContractId={selectedVault.id}
            paused={data.paused}
            onChanged={() => void refetch()}
          />
        )}
      </div>
    </div>
  );
}
