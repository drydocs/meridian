import type { Decimal } from "@meridian/strategies";

/** A ratio such as 0.1 as a percentage with two decimals, e.g. `10.00%`. */
export function formatRiskPercent(value: Decimal): string {
  return `${value.mul("100").toFixed(2)}%`;
}

/** A unitless ratio such as Sharpe with two decimals. */
export function formatRiskRatio(value: Decimal): string {
  return value.toFixed(2);
}

/** Rounds to `places` and drops trailing zeros, e.g. `52.14` or `365`. */
export function formatTrimmed(value: Decimal, places: number): string {
  return value.toFixed(places).replace(/\.?0+$/, "");
}

/** A confidence level such as 0.95 as a percentage, e.g. `95%`. */
export function formatConfidence(value: Decimal): string {
  return `${formatTrimmed(value.mul("100"), 4)}%`;
}
