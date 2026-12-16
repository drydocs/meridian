export interface Threshold {
  min?: number;
  max?: number;
  label: string;
}

export interface ExtractedValues {
  scores: Record<string, number | null>;
  metrics: Record<string, number | null>;
}

export interface Medians {
  scores: Record<string, number | null>;
  metrics: Record<string, number | null>;
}

export const THRESHOLDS: Record<string, Threshold>;

export function runOnce(baseUrl: string, outputPath: string): unknown;
export function extractValues(report: unknown): ExtractedValues;
export function median(values: Array<number | null | undefined>): number | null;
export function computeMedians(runs: ExtractedValues[]): Medians;
export function checkThresholds(medians: Medians): string[];
export function printSummary(medians: Medians): void;
