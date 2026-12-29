import type { ComposedAttribution } from "@meridian/strategies";
import { formatDecimal } from "../lib/format";

export interface CompositionAttributionPanelProps {
  readonly attribution: ComposedAttribution;
}

export function CompositionAttributionPanel({
  attribution,
}: CompositionAttributionPanelProps) {
  return (
    <section
      className="panel attribution-panel"
      aria-label="Member attribution"
      data-testid="attribution-panel"
    >
      <div className="run-summary__header">
        <h3 className="run-summary__title">Member attribution</h3>
        <span className="run-summary__meta">
          Total PnL {formatDecimal(attribution.totalPnl.toString())} · Total
          fees {formatDecimal(attribution.totalFees.toString())}
        </span>
      </div>
      <table className="attribution-table" data-testid="attribution-table">
        <thead>
          <tr>
            <th>Member</th>
            <th>Initial capital</th>
            <th>Final value</th>
            <th>PnL</th>
            <th>Fees</th>
          </tr>
        </thead>
        <tbody>
          {attribution.members.map((member) => (
            <tr key={member.id} data-testid={`attribution-row-${member.id}`}>
              <td>{member.id}</td>
              <td>{formatDecimal(member.initialCapital.toString())}</td>
              <td data-testid={`attribution-value-${member.id}`}>
                {formatDecimal(member.finalValue.toString())}
              </td>
              <td data-testid={`attribution-pnl-${member.id}`}>
                {formatDecimal(member.pnlContribution.toString())}
              </td>
              <td data-testid={`attribution-fees-${member.id}`}>
                {formatDecimal(member.totalFees.toString())}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
