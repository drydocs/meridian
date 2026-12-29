import { useMemo, useState } from "react";
import type { ChangeEvent } from "react";
import { MARKET_REGIMES } from "@meridian/strategies";
import type { MarketRegime } from "@meridian/strategies";
import { formatDecimal } from "../lib/format";
import type { MetricResult } from "../lib/risk-series";
import {
  filterOpportunityCells,
  formatOpportunityScore,
  runOpportunityScan,
  SUPPORTED_SCANNER_STRATEGY_IDS,
  DEFAULT_OPPORTUNITY_SCANNER_SEED,
} from "../lib/opportunity-scanner";
import type { OpportunityCell } from "../lib/opportunity-scanner";

function formatAmount(value: { toFixed(places: number): string }): string {
  return formatDecimal(value.toFixed(2));
}

function formatPercent(metric: MetricResult): string {
  return metric.status === "ok"
    ? `${metric.value.mul("100").toFixed(2)}%`
    : "Not available";
}

function formatRatio(metric: MetricResult): string {
  return metric.status === "ok" ? metric.value.toFixed(2) : "Not available";
}

function MetricValue({
  metric,
  format,
}: {
  readonly metric: MetricResult;
  readonly format: (value: MetricResult) => string;
}) {
  return (
    <span title={metric.status === "insufficient" ? metric.reason : undefined}>
      {format(metric)}
    </span>
  );
}

function ResultRow({ cell, rank }: { cell: OpportunityCell; rank: number }) {
  return (
    <tr data-testid="scanner-result-row">
      <td>{rank}</td>
      <th scope="row">{cell.strategyId}</th>
      <td>{cell.regime}</td>
      <td title="Return divided by maximum drawdown">
        {formatOpportunityScore(cell.score)}
      </td>
      <td>{formatAmount(cell.finalValue)}</td>
      <td>{formatAmount(cell.pnl)}</td>
      <td>{formatPercent({ status: "ok", value: cell.returnRate })}</td>
      <td>
        <MetricValue metric={cell.maxDrawdown} format={formatPercent} />
      </td>
      <td>
        <MetricValue metric={cell.annualizedSharpe} format={formatRatio} />
      </td>
      <td>
        <MetricValue metric={cell.valueAtRisk} format={formatPercent} />
      </td>
      <td>{formatAmount(cell.fees)}</td>
      <td>{cell.runLengthSteps}</td>
    </tr>
  );
}

export function OpportunityScannerView() {
  const [cells, setCells] = useState<OpportunityCell[]>([]);
  const [hasScanned, setHasScanned] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [regime, setRegime] = useState<MarketRegime | "all">("all");
  const [strategyId, setStrategyId] = useState<string | "all">("all");
  const [minimumRunLength, setMinimumRunLength] = useState("1");
  const parsedMinimumRunLength = Number(minimumRunLength);
  const hasValidMinimumRunLength =
    Number.isSafeInteger(parsedMinimumRunLength) && parsedMinimumRunLength >= 1;
  const filteredCells = useMemo(
    () =>
      hasValidMinimumRunLength
        ? filterOpportunityCells(cells, {
            regime,
            strategyId,
            minimumRunLength: parsedMinimumRunLength,
          })
        : [],
    [
      cells,
      hasValidMinimumRunLength,
      parsedMinimumRunLength,
      regime,
      strategyId,
    ]
  );

  const runScan = async () => {
    setRunning(true);
    setError(null);
    try {
      setCells(await runOpportunityScan());
      setHasScanned(true);
    } catch (scanError) {
      setCells([]);
      setHasScanned(true);
      setError(
        scanError instanceof Error ? scanError.message : String(scanError)
      );
    } finally {
      setRunning(false);
    }
  };

  const setStrategy = (event: ChangeEvent<HTMLSelectElement>) => {
    setStrategyId(event.target.value);
  };

  return (
    <div className="view" data-testid="view-opportunity-scanner">
      <div className="view__header">
        <h2 className="view__title">Opportunity scanner</h2>
        <p className="view__description">
          Compare built-in strategies across deterministic market regimes. This
          scanner uses synthetic data only and never fetches live prices.
        </p>
      </div>

      <section className="panel scanner-panel" aria-label="Scanner controls">
        <div className="scanner-filters">
          <div className="field">
            <label className="field__label" htmlFor="scanner-regime">
              Regime
            </label>
            <select
              id="scanner-regime"
              className="field__control"
              value={regime}
              onChange={(event) =>
                setRegime(event.target.value as MarketRegime | "all")
              }
              data-testid="scanner-filter-regime"
            >
              <option value="all">All regimes</option>
              {MARKET_REGIMES.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="scanner-strategy">
              Strategy
            </label>
            <select
              id="scanner-strategy"
              className="field__control"
              value={strategyId}
              onChange={setStrategy}
              data-testid="scanner-filter-strategy"
            >
              <option value="all">All strategies</option>
              {SUPPORTED_SCANNER_STRATEGY_IDS.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="scanner-minimum-length">
              Minimum run length (steps)
            </label>
            <input
              id="scanner-minimum-length"
              className="field__control"
              type="number"
              min="1"
              step="1"
              value={minimumRunLength}
              onChange={(event) => setMinimumRunLength(event.target.value)}
              aria-invalid={!hasValidMinimumRunLength}
              aria-describedby={
                hasValidMinimumRunLength
                  ? undefined
                  : "scanner-minimum-length-error"
              }
              data-testid="scanner-filter-minimum-length"
            />
            {!hasValidMinimumRunLength && (
              <span
                className="field__error"
                id="scanner-minimum-length-error"
                role="alert"
              >
                Enter a positive whole number of steps.
              </span>
            )}
          </div>
        </div>
        <div className="scenario-form__actions">
          <button
            type="button"
            className="button button--primary"
            onClick={runScan}
            disabled={running}
            data-testid="run-opportunity-scan"
          >
            {running ? "Scanning…" : "Run scan"}
          </button>
        </div>
        <p className="scanner-note">
          Score = return ÷ maximum drawdown. A zero-drawdown gain scores +∞; a
          zero return with no drawdown scores 0, and a loss with no drawdown
          scores −∞. Ties use final value, strategy ID, then regime. Seed:{" "}
          {DEFAULT_OPPORTUNITY_SCANNER_SEED} (the regime is appended to keep
          strategies on the same path).
        </p>
      </section>

      {error !== null && (
        <div
          className="alert alert--error"
          role="alert"
          data-testid="scan-error"
        >
          <span className="alert__title">Scan failed</span>
          <p className="alert__body">{error}</p>
        </div>
      )}

      {hasScanned && filteredCells.length > 0 && (
        <section
          className="panel scanner-results"
          aria-label="Ranked opportunity scan results"
          data-testid="scanner-results"
        >
          <div className="scanner-results__header">
            <h3 className="run-summary__title">Ranked results</h3>
            <span className="run-summary__meta">
              {filteredCells.length} of {cells.length} combinations
            </span>
          </div>
          <div className="scanner-table-wrap">
            <table className="scanner-table">
              <thead>
                <tr>
                  <th scope="col">Rank</th>
                  <th scope="col">Strategy</th>
                  <th scope="col">Regime</th>
                  <th scope="col">Score</th>
                  <th scope="col">Final value</th>
                  <th scope="col">PnL</th>
                  <th scope="col">Return</th>
                  <th scope="col">Max drawdown</th>
                  <th scope="col">Annualized Sharpe</th>
                  <th scope="col">VaR (95%)</th>
                  <th scope="col">Fees</th>
                  <th scope="col">Steps</th>
                </tr>
              </thead>
              <tbody>
                {filteredCells.map((cell, index) => (
                  <ResultRow
                    key={`${cell.strategyId}:${cell.regime}`}
                    cell={cell}
                    rank={index + 1}
                  />
                ))}
              </tbody>
            </table>
          </div>
          <p className="scanner-note">
            Filters only hide completed results; changing them does not rerun or
            alter the underlying simulations. VaR is shown as a loss magnitude
            (a negative value represents a gain).
          </p>
        </section>
      )}

      {hasScanned && filteredCells.length === 0 && (
        <div className="empty-state" data-testid="empty-scanner">
          <h3 className="empty-state__title">
            {cells.length === 0
              ? "No scan results"
              : "No results match these filters"}
          </h3>
          <p className="empty-state__body">
            {cells.length === 0
              ? "The scanner could not produce any supported strategy and regime runs. Try running the scan again."
              : "Adjust the regime, strategy, or minimum run length to include completed runs."}
          </p>
        </div>
      )}

      {!hasScanned && (
        <div className="empty-state" data-testid="empty-scanner">
          <h3 className="empty-state__title">Ready to scan</h3>
          <p className="empty-state__body">
            Run the deterministic strategy and regime matrix to see ranked
            risk-adjusted results.
          </p>
        </div>
      )}
    </div>
  );
}
