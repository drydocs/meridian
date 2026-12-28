const TICK_STEPS = [1, 2, 2.5, 5, 10];

/**
 * Evenly spaced round axis ticks that cover `min` to `max`. A flat series gets
 * a range around its value, so its line is drawn mid-plot.
 */
export function niceTicks(min: number, max: number): readonly number[] {
  const padding = min === max ? Math.abs(min) * 0.1 || 1 : 0;
  const low = min - padding;
  const high = max + padding;
  const roughStep = (high - low) / 3;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const step =
    magnitude *
    (TICK_STEPS.find((factor) => factor * magnitude >= roughStep) ?? 10);
  const first = Math.floor(low / step);
  const last = Math.ceil(high / step);
  return Array.from(
    { length: last - first + 1 },
    (_, index) => (first + index) * step
  );
}
