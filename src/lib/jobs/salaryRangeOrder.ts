/**
 * Ingest guard for the salary range CHECK (min <= max). A source that reports an inverted range (min > max,
 * usually a swapped pair) gets the two values swapped: both numbers are source values, only their order was wrong.
 * A pair containing a non-finite or negative number is not ordered by guess: that side is nulled.
 */
export interface SalaryPair {
  min: number | null | undefined;
  max: number | null | undefined;
}

function clean(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

export function orderSalaryRange(pair: SalaryPair): { min: number | null; max: number | null; swapped: boolean } {
  const min = clean(pair.min);
  const max = clean(pair.max);
  if (min !== null && max !== null && min > max) return { min: max, max: min, swapped: true };
  return { min, max, swapped: false };
}
