import { useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { formatDecimal } from "../lib/format";
import {
  estimateRunHistoryBytes,
  exportRunRecords,
  importRunRecords,
  runHistoryExportFilename,
  RunHistoryImportError,
  singleRunExportFilename,
} from "../lib/run-history";
import type { RunRecord } from "../lib/run-history";

interface HistoryViewProps {
  readonly records: readonly RunRecord[];
  readonly droppedRecords: boolean;
  readonly evictedCount?: number;
  readonly selectedRunIds: ReadonlySet<string>;
  readonly onOpenRun: (record: RunRecord) => void;
  readonly onDeleteRun: (id: string) => void;
  readonly onClearHistory: () => void;
  readonly onToggleComparison: (id: string) => void;
  readonly onImportRuns?: (records: readonly RunRecord[]) => void;
}

function downloadJsonFile(content: string, filename: string): void {
  const blob = new Blob([content], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    URL.revokeObjectURL(url);
  }
}

function formatStorageSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function HistoryView({
  records,
  droppedRecords,
  evictedCount = 0,
  selectedRunIds,
  onOpenRun,
  onDeleteRun,
  onClearHistory,
  onToggleComparison,
  onImportRuns,
}: HistoryViewProps) {
  const storedBytes = records.length > 0 ? estimateRunHistoryBytes(records) : 0;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importStatus, setImportStatus] = useState<string | null>(null);

  const handleExportAll = () => {
    downloadJsonFile(exportRunRecords(records), runHistoryExportFilename());
  };

  const handleExportSingle = (record: RunRecord) => {
    downloadJsonFile(
      exportRunRecords([record]),
      singleRunExportFilename(record.id)
    );
  };

  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;

    try {
      const text = await file.text();
      const result = importRunRecords(text, records);
      onImportRuns?.(result.records);
      setImportStatus(
        `Imported ${result.imported} runs. Skipped ${result.skippedInvalid} invalid and ${result.skippedDuplicate} duplicates.`
      );
    } catch (error) {
      if (error instanceof RunHistoryImportError) {
        setImportStatus(error.message);
      } else {
        setImportStatus("Could not read the selected import file.");
      }
    }
  };

  return (
    <div className="view" data-testid="view-history">
      <div className="view__header">
        <h2 className="view__title">Run History</h2>
        <p className="view__description">
          Review previous simulation runs, generated reports, and risk
          parameters.
        </p>
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleFileChange}
        style={{ display: "none" }}
        aria-label="Import saved runs JSON file"
        data-testid="import-history-input"
      />
      {droppedRecords && (
        <p
          className="history-notice"
          role="status"
          data-testid="history-notice"
        >
          Some saved runs could not be read and were skipped. They stay in
          browser storage, and the remaining history is available below.
        </p>
      )}
      {evictedCount > 0 && (
        <p
          className="history-notice"
          role="status"
          data-testid="history-eviction-notice"
        >
          {evictedCount} oldest {evictedCount === 1 ? "run was" : "runs were"}{" "}
          removed to fit browser storage.
        </p>
      )}
      {importStatus !== null && (
        <p
          className="history-notice"
          role="status"
          data-testid="history-import-status"
        >
          {importStatus}
        </p>
      )}
      {records.length === 0 ? (
        <div className="empty-state" data-testid="empty-history">
          <div className="empty-state__icon" aria-hidden="true">
            <svg
              width="36"
              height="36"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"
              />
            </svg>
          </div>
          <h3 className="empty-state__title">No past runs recorded</h3>
          <p className="empty-state__body">
            Completed simulation runs will be listed here with performance
            summaries, drawdown curves, and risk metrics.
          </p>
          <button
            type="button"
            className="button button--secondary"
            onClick={handleImportClick}
            data-testid="import-history"
          >
            Import
          </button>
        </div>
      ) : (
        <section className="panel history" aria-label="Saved runs">
          <div className="history__header">
            <p className="history__count">
              {records.length} saved {records.length === 1 ? "run" : "runs"} ·{" "}
              <span data-testid="history-storage-size">
                {formatStorageSize(storedBytes)}
              </span>
            </p>
            <div className="history__actions">
              <button
                type="button"
                className="button button--secondary"
                onClick={handleImportClick}
                data-testid="import-history"
              >
                Import
              </button>
              <button
                type="button"
                className="button button--secondary"
                onClick={handleExportAll}
                data-testid="export-all-history"
              >
                Export all
              </button>
              <button
                type="button"
                className="button button--danger"
                onClick={onClearHistory}
                data-testid="clear-history"
              >
                Clear all
              </button>
            </div>
          </div>
          <div className="history__list">
            {records.map((record) => {
              const pnl = record.result.strategyEquity.sub(
                record.result.initialCash
              );
              const isSelected = selectedRunIds.has(record.id);
              return (
                <article
                  className="history-run"
                  key={record.id}
                  data-testid="history-run"
                >
                  <div className="history-run__details">
                    <h3 className="history-run__title">
                      {record.scenario.strategy.id}@
                      {record.scenario.strategy.version}
                    </h3>
                    <p className="history-run__window">
                      {record.scenario.window.start} to{" "}
                      {record.scenario.window.end}
                    </p>
                    <p className="history-run__time">
                      Run {new Date(record.createdAt).toLocaleString()}
                    </p>
                    {record.snapshotsDownsampled && (
                      <span
                        className="history-run__downsampled"
                        data-testid={`downsampled-flag-${record.id}`}
                      >
                        Downsampled ({record.result.snapshots.length} points)
                      </span>
                    )}
                  </div>
                  <dl className="history-run__metrics">
                    <div>
                      <dt>Final value</dt>
                      <dd>
                        {formatDecimal(record.result.finalValue.toString())}
                      </dd>
                    </div>
                    <div>
                      <dt>PnL</dt>
                      <dd>{formatDecimal(pnl.toString())}</dd>
                    </div>
                  </dl>
                  <div className="history-run__actions">
                    <button
                      type="button"
                      className="button button--secondary"
                      onClick={() => onOpenRun(record)}
                      data-testid={`open-run-${record.id}`}
                    >
                      Open run
                    </button>
                    <button
                      type="button"
                      className="button button--secondary"
                      onClick={() => handleExportSingle(record)}
                      aria-label={`Export ${record.scenario.strategy.id} run`}
                      data-testid={`export-run-${record.id}`}
                    >
                      Export
                    </button>
                    <label className="history-run__select">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => onToggleComparison(record.id)}
                        data-testid={`compare-run-${record.id}`}
                      />
                      Compare
                    </label>
                    <button
                      type="button"
                      className="button button--secondary"
                      onClick={() => onDeleteRun(record.id)}
                      aria-label={`Delete ${record.scenario.strategy.id} run`}
                      data-testid={`delete-run-${record.id}`}
                    >
                      Delete
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
