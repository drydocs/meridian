import { useState } from "react";
import { useTranslation } from "react-i18next";
import { APP_NETWORK } from "@meridian/shared";
import { useGovernanceState } from "../../hooks/useGovernanceState";
import { getTransactionExplorerUrl } from "../../lib/explorer";
import { formatDuration, formatNumber } from "../../lib/format";
import { MigrationCancelControls } from "./MigrationCancelControls";

const LEDGER_SECONDS = 5;
const STROOPS_PER_USDC = 1e7;

function shorten(value: string): string {
  return value.length > 14
    ? `${value.slice(0, 8)}...${value.slice(-6)}`
    : value;
}

export function GovernancePanel({
  vaultId = "meridian-usdc",
}: {
  vaultId?: string;
}) {
  const { t, i18n } = useTranslation();
  const { data, isLoading, isError, refetch } = useGovernanceState();
  // Held here, not in the cancel controls: the refetch after a cancel finds no
  // migration and unmounts them, which would drop the confirmation and link.
  const [cancelHash, setCancelHash] = useState<string | null>(null);

  const usdc = (stroops: string) =>
    formatNumber(Number(stroops) / STROOPS_PER_USDC, i18n.language, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

  return (
    <div className="rounded-2xl border border-gray-800 bg-deep overflow-hidden">
      <div className="px-6 pt-5 pb-4 border-b border-gray-800">
        <p className="text-sm font-semibold text-paper">
          {t("admin.governance.title")}
        </p>
      </div>

      <div className="px-6 py-5 space-y-5">
        {isLoading ? (
          <div className="h-16 bg-gray-800 rounded animate-pulse" />
        ) : isError || !data ? (
          <div className="rounded-xl border border-amber-800/70 bg-amber-950/20 px-4 py-3.5 flex items-center justify-between gap-3">
            <p className="text-sm text-amber-400">
              {t("admin.governance.loadError")}
            </p>
            <button
              onClick={() => void refetch()}
              className="shrink-0 rounded-lg border border-amber-800/70 px-3 py-1.5 text-xs font-medium text-amber-300 hover:border-amber-700 hover:text-amber-200 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:outline-none"
            >
              {t("common.retry")}
            </button>
          </div>
        ) : (
          <>
            <section data-testid="governance-migration">
              <p className="text-xs text-gray-400 mb-2">
                {t("admin.governance.migration")}
              </p>
              {cancelHash && (
                <div
                  className="mb-3 space-y-2 rounded-xl border border-gray-800 bg-gray-900/50 p-4"
                  data-testid="migration-cancel-success"
                >
                  <p className="text-xs text-emerald-400">
                    {t("admin.governance.cancelSuccess")}
                  </p>
                  <a
                    href={getTransactionExplorerUrl(
                      APP_NETWORK.network,
                      cancelHash
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="migration-cancel-explorer-link"
                    className="block text-xs text-blue-400 hover:text-blue-300"
                  >
                    {t("admin.governance.viewTx")}
                  </a>
                  <button
                    type="button"
                    onClick={() => setCancelHash(null)}
                    data-testid="migration-cancel-dismiss"
                    className="rounded-lg border border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-300 hover:bg-gray-800"
                  >
                    {t("admin.governance.close")}
                  </button>
                </div>
              )}
              {data.migration === null ? (
                <p
                  className="text-sm text-paper"
                  data-testid="governance-migration-none"
                >
                  {t("admin.governance.noMigration")}
                </p>
              ) : (
                <MigrationDetails
                  migration={data.migration}
                  usdc={usdc}
                  vaultId={vaultId}
                  onCancelled={(txHash) => {
                    setCancelHash(txHash);
                    void refetch();
                  }}
                />
              )}
            </section>

            <div className="grid grid-cols-2 gap-y-5 gap-x-4">
              <div className="col-span-2">
                <p className="text-xs text-gray-400 mb-1">
                  {t("admin.governance.pendingAdmin")}
                </p>
                <p
                  data-testid="governance-pending-admin"
                  className="text-sm font-semibold text-paper break-all"
                >
                  {data.pendingAdmin ?? t("admin.governance.none")}
                </p>
              </div>
              <div>
                <p className="text-xs text-gray-400 mb-1">
                  {t("admin.governance.totalDepositCap")}
                </p>
                <p
                  data-testid="governance-total-cap"
                  className="text-sm font-semibold text-paper tabular-nums"
                >
                  {data.totalDepositCap === "0"
                    ? t("admin.governance.uncapped")
                    : usdc(data.totalDepositCap)}
                </p>
              </div>
              <div>
                <p className="text-xs text-gray-400 mb-1">
                  {t("admin.governance.depositCap")}
                </p>
                <p
                  data-testid="governance-deposit-cap"
                  className="text-sm font-semibold text-paper tabular-nums"
                >
                  {data.depositCap === "0"
                    ? t("admin.governance.uncapped")
                    : usdc(data.depositCap)}
                </p>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function MigrationDetails({
  migration,
  usdc,
  vaultId,
  onCancelled,
}: {
  migration: NonNullable<
    ReturnType<typeof useGovernanceState>["data"]
  >["migration"] & {};
  usdc: (stroops: string) => string;
  vaultId: string;
  onCancelled: (txHash: string) => void;
}) {
  const { t } = useTranslation();
  const remaining = Math.max(
    0,
    migration.executableLedger - migration.currentLedger
  );
  const ready = migration.status === "ready";

  return (
    <div className="space-y-3">
      <span
        data-testid="governance-migration-status"
        className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${
          ready
            ? "bg-red-950/40 text-red-400 border border-red-800/70"
            : "bg-amber-950/40 text-amber-400 border border-amber-800/70"
        }`}
      >
        {t(
          ready
            ? "admin.governance.status.ready"
            : "admin.governance.status.cooling"
        )}
      </span>

      {!migration.adapterRecognised && (
        <p
          role="alert"
          data-testid="governance-unrecognised"
          className="rounded-xl border border-red-800/70 bg-red-950/20 px-4 py-3 text-sm text-red-400"
        >
          {t("admin.governance.unrecognised")}
        </p>
      )}

      <dl className="grid grid-cols-2 gap-y-3 gap-x-4 text-xs">
        <div className="col-span-2">
          <dt className="text-gray-400 mb-1">{t("admin.governance.target")}</dt>
          <dd
            data-testid="governance-target"
            className="text-sm font-semibold text-paper break-all"
            title={migration.adapter}
          >
            {shorten(migration.adapter)}
          </dd>
        </div>
        <div>
          <dt className="text-gray-400 mb-1">
            {t("admin.governance.snapshotAssets")}
          </dt>
          <dd className="text-sm font-semibold text-paper tabular-nums">
            {usdc(migration.snapshotAssets)}
          </dd>
        </div>
        <div>
          <dt className="text-gray-400 mb-1">
            {t("admin.governance.executableLedger")}
          </dt>
          <dd className="text-sm font-semibold text-paper tabular-nums">
            {migration.executableLedger}
          </dd>
        </div>
        <div className="col-span-2">
          <dt className="text-gray-400 mb-1">
            {t("admin.governance.remaining")}
          </dt>
          <dd
            data-testid="governance-countdown"
            className="text-sm font-semibold text-paper"
          >
            {ready
              ? t("admin.governance.readyNow")
              : t("admin.governance.remainingValue", {
                  ledgers: remaining,
                  duration: formatDuration(remaining * LEDGER_SECONDS * 1000),
                })}
          </dd>
        </div>
      </dl>

      <MigrationCancelControls vaultId={vaultId} onChanged={onCancelled} />
    </div>
  );
}
