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
  // A single stated figure is both the floor and the ceiling. Measured 12 Dec 2026: 126 active rows carried one
  // side only (112 max-only, 14 min-only) while the posting stated one figure ("EUR 650 /mo"), so a reader of
  // salary_min saw "no salary" on a posting that states one. A consumer that drops nulls would lose the row
  // entirely; applySalaryMin keeps them, so the cost today is a row that never clears a floor it should clear.
  // Whether the source said "From X" (floor only) or "X" (single figure) is provenance: that is a separate
  // column and a separate change, deliberately not in this one. Until it exists, the value is mirrored.
  // Only an absent side is mirrored: a side that was present but non-finite or negative is a broken value, not
  // an unstated one, and guessing a bound from it is what the check above refuses to do.
  if (min !== null && pair.max == null) return { min, max: min, swapped: false };
  if (max !== null && pair.min == null) return { min: max, max, swapped: false };
  return { min, max, swapped: false };
}
