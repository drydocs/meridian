import { formatDecimal } from "../lib/format";
import {
  formatConfidence,
  formatRiskPercent,
  formatRiskRatio,
} from "../lib/risk-format";
import type { MetricResult, RunRiskMetrics } from "../lib/risk-series";
import type { RunRecord } from "../lib/run-history";
import { scenarioStrategyLabel } from "../lib/scenario-form";

interface RiskRowProps {
  readonly id: string;
  readonly label: string;
  readonly result: MetricResult;
  readonly format: typeof formatRiskPercent;
}

function RiskRow({ id, label, result, format }: RiskRowProps) {
  return (
    <div>
      <dt>{label}</dt>
      <dd data-testid={`comparison-${id}`}>
        {result.status === "ok" ? format(result.value) : "Not enough data"}
      </dd>
    </div>
  );
}

function RiskRows({ riskMetrics }: { readonly riskMetrics: RunRiskMetrics }) {
  const { summary } = riskMetrics;
  if (summary.kind === "invalid") {
    return (
      <div>
        <dt>Risk metrics</dt>
        <dd data-testid="comparison-risk-invalid">Not available</dd>
      </div>
    );
  }
  return (
    <>
      <RiskRow
        id="max-drawdown"
        label="Max drawdown"
        result={summary.maxDrawdown}
        format={formatRiskPercent}
      />
      <RiskRow
        id="sharpe"
        label="Sharpe ratio (annualized)"
        result={summary.annualizedSharpe}
        format={formatRiskRatio}
      />
      <RiskRow
        id="var"
        label={`Value at risk (${formatConfidence(summary.confidenceLevel)})`}
        result={summary.valueAtRisk}
        format={formatRiskPercent}
      />
    </>
  );
}

function describeParams(params: Readonly<Record<string, string>>): string {
  const entries = Object.entries(params);
  return entries.length === 0
    ? "Default parameters"
    : entries.map(([key, value]) => `${key}: ${value}`).join(", ");
}

export function ComparisonView({
  records,
}: {
  readonly records: readonly RunRecord[];
}) {
  return (
    <div className="view" data-testid="view-comparison">
      <div className="view__header">
        <h2 className="view__title">Comparison</h2>
        <p className="view__description">
          Compare multiple simulation runs side-by-side to evaluate strategy
          variants and market regimes.
        </p>
      </div>
      {records.length === 0 ? (
        <div className="empty-state" data-testid="empty-comparison">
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
                d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 0 1 3 19.875v-6.75ZM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V8.625ZM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V4.125Z"
              />
            </svg>
          </div>
          <h3 className="empty-state__title">No runs to compare</h3>
          <p className="empty-state__body">
            Select completed simulation runs from history to compare their
            performance and risk metrics.
          </p>
        </div>
      ) : (
        <div className="panel comparison" data-testid="comparison-runs">
          {records.map((record) => (
            <article className="comparison-run" key={record.id}>
              <h3>{scenarioStrategyLabel(record.scenario)}</h3>
              <p data-testid="comparison-params">
                {record.scenario.strategy
                  ? describeParams(record.scenario.strategy.params)
                  : "Parameters set per composition member"}
              </p>
              <p>
                {record.scenario.window.start} to {record.scenario.window.end}
              </p>
              <dl>
                <div>
                  <dt>Final value</dt>
                  <dd>{formatDecimal(record.result.finalValue.toString())}</dd>
                </div>
                <div>
                  <dt>PnL</dt>
                  <dd>
                    {formatDecimal(
                      record.result.strategyEquity
                        .sub(record.result.initialCash)
                        .toString()
                    )}
                  </dd>
                </div>
                <RiskRows riskMetrics={record.riskMetrics} />
              </dl>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
