import { useTranslation } from "react-i18next";
import {
  APP_ADDRESSES,
  APP_NETWORK,
  APP_VAULTS,
  type SupportedStablecoin,
  type VaultRegistryEntry,
} from "@meridian/shared";
import { useVaultState } from "../hooks/useVaultState";
import { VaultStatePanel } from "../components/admin/VaultStatePanel";
import { AdminActionHistory } from "../components/dashboard/AdminActionHistory";
import { ErrorBoundary } from "../components/ui/ErrorBoundary";
import { ServiceStatusPanel } from "../components/status/ServiceStatusPanel";

// Migration cooldown is a compile-time Rust constant
// (packages/contracts/vault/src/storage.rs's MIN_LEDGER_GAP), not something
// queryable on-chain, so it's hardcoded here rather than fetched.
const MIGRATION_COOLDOWN_LEDGERS = 17_280;

const EXPLORER_CONTRACT_BASE: Record<string, string> = {
  testnet: "https://stellar.expert/explorer/testnet/contract",
  mainnet: "https://stellar.expert/explorer/public/contract",
};

interface AddressRow {
  key: string;
  label: string;
  address: string | undefined;
}

function AddressList({ rows }: { rows: AddressRow[] }) {
  const { t } = useTranslation();
  const explorerBase = EXPLORER_CONTRACT_BASE[APP_NETWORK.network];

  return (
    <div className="divide-y divide-gray-800">
      {rows.map((row) => (
        <div
          key={row.key}
          className="flex items-center justify-between gap-4 py-3.5"
        >
          <span className="text-sm text-gray-400 shrink-0">{row.label}</span>
          {row.address ? (
            <a
              href={`${explorerBase}/${row.address}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm text-blue-400 hover:text-blue-300 transition-colors duration-150 font-mono truncate focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:outline-none rounded"
              title={row.address}
            >
              {row.address.slice(0, 6)}...{row.address.slice(-6)}
            </a>
          ) : (
            <span className="text-sm text-gray-400">
              {t("status.addresses.notDeployed")}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

export function StatusPage() {
  const { t } = useTranslation();
  const { data: vaultState } = useVaultState();

  const vaultRows: AddressRow[] = [];
  for (const [asset, entry] of Object.entries(APP_VAULTS) as Array<
    [SupportedStablecoin, VaultRegistryEntry | undefined]
  >) {
    if (!entry) continue;
    if (asset === "USDC") {
      vaultRows.push(
        {
          key: `vault-${asset}`,
          label: t("status.addresses.vault"),
          address: entry.vault || undefined,
        },
        {
          key: `adapter-${asset}`,
          label: t("status.addresses.adapter"),
          address: vaultState?.adapterId,
        },
        {
          key: `share-${asset}`,
          label: t("status.addresses.musdc"),
          address: entry.shareToken || undefined,
        }
      );
    } else {
      vaultRows.push(
        {
          key: `vault-${asset}`,
          label: t("status.addresses.vaultForAsset", { asset }),
          address: entry.vault || undefined,
        },
        {
          key: `share-${asset}`,
          label: t("status.addresses.shareTokenForAsset", { asset }),
          address: entry.shareToken || undefined,
        }
      );
    }
  }

  const assetRows: AddressRow[] = Object.entries(APP_ADDRESSES.assets).map(
    ([assetKey, address]) => ({
      key: `asset-${assetKey}`,
      label: t(`status.addresses.${assetKey}`),
      address: address || undefined,
    })
  );

  const addressRows: AddressRow[] = [...vaultRows, ...assetRows];

  return (
    <div className="min-h-[100dvh] bg-night text-paper">
      <main
        id="main-content"
        tabIndex={-1}
        className="max-w-2xl mx-auto px-safe sm:px-6 pt-6 pb-safe sm:pt-10 sm:pb-10 space-y-6 outline-none"
      >
        <div>
          <div className="flex items-center gap-3 mb-2">
            <h1 className="text-lg font-extrabold text-paper">
              {t("status.title")}
            </h1>
            <span className="rounded-full border border-gray-700 px-2.5 py-0.5 text-xs font-medium text-gray-400 uppercase">
              {APP_NETWORK.network}
            </span>
          </div>
          <p className="text-sm text-gray-400">{t("status.subtitle")}</p>
        </div>

        <div className="rounded-2xl border border-gray-800 bg-deep overflow-hidden px-6">
          <h2 className="text-sm font-semibold text-gray-400 uppercase tracking-wider pt-6 pb-1">
            {t("status.addresses.title")}
          </h2>
          <AddressList rows={addressRows} />
        </div>

        <ErrorBoundary>
          <ServiceStatusPanel />
        </ErrorBoundary>

        <ErrorBoundary>
          <VaultStatePanel />
        </ErrorBoundary>

        <div className="rounded-2xl border border-gray-800 bg-deep overflow-hidden px-6 py-6">
          <h2 className="text-sm font-semibold text-gray-400 uppercase tracking-wider mb-4">
            {t("status.parameters.title")}
          </h2>
          <div className="flex items-center justify-between py-1">
            <span className="text-sm text-gray-400">
              {t("status.parameters.migrationCooldown")}
            </span>
            <span className="text-sm text-paper tabular-nums">
              {t("status.parameters.migrationCooldownValue", {
                ledgers: MIGRATION_COOLDOWN_LEDGERS,
              })}
            </span>
          </div>
          <p className="text-xs text-gray-400 mt-4">
            {t("status.parameters.note")}
          </p>
        </div>

        <ErrorBoundary>
          <AdminActionHistory
            vaultId="meridian-usdc"
            network={APP_NETWORK.network}
            source="public"
          />
        </ErrorBoundary>

        <div className="rounded-2xl border border-gray-800 bg-deep overflow-hidden px-6 py-6">
          <h2 className="text-sm font-semibold text-gray-400 uppercase tracking-wider mb-2">
            {t("status.audit.title")}
          </h2>
          <p className="text-sm text-gray-400">
            {t("status.audit.notYetAvailable")}
          </p>
        </div>
      </main>
    </div>
  );
}
