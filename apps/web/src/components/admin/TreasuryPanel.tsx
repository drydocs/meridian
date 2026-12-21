import { useState } from "react";
import { useTranslation } from "react-i18next";
import { treasuryFeesToCsv } from "@meridian/shared";
import { useTreasurySummary } from "../../hooks/useTreasurySummary";
import { formatStroops } from "../../lib/format";

function shorten(value: string): string {
  return value.length > 14
    ? `${value.slice(0, 6)}...${value.slice(-6)}`
    : value;
}

function downloadCsv(csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "treasury-fees.csv";
  link.click();
  URL.revokeObjectURL(url);
}

export function TreasuryPanel() {
  const { t, i18n } = useTranslation();
  const {
    data,
    isLoading,
    isError,
    refetch,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useTreasurySummary();
  const [exporting, setExporting] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);

  // The treasury address and balance are read fresh with every page, so the
  // newest page is the one that describes the vault now.
  const latest = data?.pages[data.pages.length - 1];
  const rows = data?.pages.flatMap((page) => page.events) ?? [];
  const feeTotal = (data?.pages ?? []).reduce(
    (sum, page) => sum + BigInt(page.totals.feeStroops),
    0n
  );
  const sharesTotal = (data?.pages ?? []).reduce(
    (sum, page) => sum + BigInt(page.totals.treasurySharesStroops),
    0n
  );
  const mismatches = rows.filter((row) => row.treasuryMismatch).length;

  // The file is the finance worksheet, so it must hold every fee row. Pull in
  // the remaining pages first and write nothing if any of them fails.
  async function exportCsv() {
    setExporting(true);
    setExportFailed(false);
    try {
      let pages = data?.pages ?? [];
      let more = hasNextPage;
      while (more) {
        const next = await fetchNextPage();
        if (next.isError) throw new Error("treasury page failed to load");
        pages = next.data?.pages ?? pages;
        more = next.hasNextPage;
      }
      downloadCsv(treasuryFeesToCsv(pages.flatMap((page) => page.events)));
    } catch {
      setExportFailed(true);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="rounded-2xl border border-gray-800 bg-deep overflow-hidden">
      <div className="px-6 pt-5 pb-4 border-b border-gray-800 flex items-center justify-between gap-3">
        <p className="text-sm font-semibold text-paper">
          {t("admin.treasury.title")}
        </p>
        {latest && (
          <button
            type="button"
            onClick={() => void exportCsv()}
            disabled={exporting || isFetchingNextPage}
            className="rounded-lg border border-gray-700 px-3 py-1.5 text-xs font-medium text-paper hover:border-gray-500 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:outline-none"
          >
            {t(
              exporting
                ? "admin.treasury.exporting"
                : "admin.treasury.downloadCsv"
            )}
          </button>
        )}
      </div>

      <div className="px-6 py-5 space-y-5">
        {isLoading ? (
          <div className="h-16 bg-gray-800 rounded animate-pulse" />
        ) : isError || !latest ? (
          <div className="rounded-xl border border-amber-800/70 bg-amber-950/20 px-4 py-3.5 flex items-center justify-between gap-3">
            <p className="text-sm text-amber-400">
              {t("admin.treasury.loadError")}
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
            {exportFailed && (
              <p role="alert" className="text-xs text-red-400">
                {t("admin.treasury.exportFailed")}
              </p>
            )}

            {mismatches > 0 && (
              <div
                role="alert"
                className="rounded-xl border border-amber-800/70 bg-amber-950/20 px-4 py-3 text-sm text-amber-400"
              >
                {t("admin.treasury.mismatchWarning", { count: mismatches })}
              </div>
            )}

            <div className="grid grid-cols-2 gap-y-5 gap-x-4">
              <div className="col-span-2">
                <p className="text-xs text-gray-400 mb-1">
                  {t("admin.treasury.treasury")}
                </p>
                <p
                  data-testid="treasury-address"
                  className="text-sm font-semibold text-paper break-all"
                >
                  {latest.treasury}
                </p>
              </div>
              <div>
                <p className="text-xs text-gray-400 mb-1">
                  {t("admin.treasury.balance")}
                </p>
                <p
                  data-testid="treasury-balance"
                  className="text-sm font-semibold text-paper tabular-nums"
                >
                  {formatStroops(latest.treasuryShareBalance, i18n.language)}
                </p>
              </div>
              <div>
                <p className="text-xs text-gray-400 mb-1">
                  {t("admin.treasury.feeTotal")}
                </p>
                <p
                  data-testid="treasury-fee-total"
                  className="text-sm font-semibold text-paper tabular-nums"
                >
                  {formatStroops(feeTotal.toString(), i18n.language)}
                </p>
              </div>
              <div>
                <p className="text-xs text-gray-400 mb-1">
                  {t("admin.treasury.sharesTotal")}
                </p>
                <p
                  data-testid="treasury-shares-total"
                  className="text-sm font-semibold text-paper tabular-nums"
                >
                  {formatStroops(sharesTotal.toString(), i18n.language)}
                </p>
              </div>
            </div>

            {rows.length === 0 ? (
              <p className="text-sm text-gray-400">
                {t("admin.treasury.empty")}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-gray-400">
                    <tr>
                      <th className="py-2 pr-3 font-medium">
                        {t("admin.treasury.columns.ledger")}
                      </th>
                      <th className="py-2 pr-3 font-medium">
                        {t("admin.treasury.columns.tx")}
                      </th>
                      <th className="py-2 pr-3 font-medium">
                        {t("admin.treasury.columns.caller")}
                      </th>
                      <th className="py-2 pr-3 font-medium">
                        {t("admin.treasury.columns.treasury")}
                      </th>
                      <th className="py-2 pr-3 font-medium text-right">
                        {t("admin.treasury.columns.fee")}
                      </th>
                      <th className="py-2 font-medium text-right">
                        {t("admin.treasury.columns.shares")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="text-paper">
                    {rows.map((row) => (
                      <tr
                        key={row.id}
                        data-testid="treasury-row"
                        className="border-t border-gray-800"
                      >
                        <td className="py-2 pr-3 tabular-nums">{row.ledger}</td>
                        <td className="py-2 pr-3" title={row.txHash}>
                          {shorten(row.txHash)}#{row.eventIndex}
                        </td>
                        <td className="py-2 pr-3" title={row.caller}>
                          {shorten(row.caller)}
                        </td>
                        <td className="py-2 pr-3" title={row.treasury}>
                          {shorten(row.treasury)}
                          {row.treasuryMismatch && (
                            <span
                              data-testid="treasury-mismatch-badge"
                              className="ml-2 rounded-full border border-amber-800/70 bg-amber-950/40 px-2 py-0.5 text-amber-400"
                            >
                              {t("admin.treasury.mismatchBadge")}
                            </span>
                          )}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">
                          {formatStroops(row.fee, i18n.language)}
                        </td>
                        <td className="py-2 text-right tabular-nums">
                          {formatStroops(row.treasuryShares, i18n.language)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {hasNextPage && (
              <button
                type="button"
                disabled={isFetchingNextPage}
                onClick={() => void fetchNextPage()}
                className="rounded-lg border border-gray-700 px-3 py-1.5 text-xs font-medium text-paper hover:border-gray-500 disabled:opacity-50 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:outline-none"
              >
                {t("admin.treasury.loadMore")}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
