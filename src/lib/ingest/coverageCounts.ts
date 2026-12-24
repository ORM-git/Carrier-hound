/**
 * The two coverage counts a shard visit records, side by side so they cannot be confused.
 *
 * `sources_with_rows` has meant **fetched > 0** since it was added - boards that answered - and its name says the
 * opposite. On the 22 Dec shard-5 visit it read 710/722 = 98% beside a real write-share of 505/720 = 70%, and it
 * has twice been read as the write-share. `sources_with_write` is the neighbour that means what that name suggests:
 * boards that wrote at least one row (inserted + updated, the same pair the per-source summary line prints as
 * `written`). Keeping both, computed from one array in one place, is the fix - a rename would need a reader-side
 * fallback for every stored row, and the two numbers are genuinely both wanted.
 */

/** A source's counters as recorded in summary.sources. Both fields are optional on a fresh stats object. */
export type SourceCounts = { fetched?: number; inserted?: number; updated?: number };

/** Boards that answered: fetched at least one posting. NOT the write-share. */
export function countSourcesWithRows(sources: ReadonlyArray<SourceCounts>): number {
  return sources.filter((row) => (row.fetched || 0) > 0).length;
}

/** Boards that wrote at least one row (inserted + updated). This is the write-share numerator. */
export function countSourcesWithWrite(sources: ReadonlyArray<SourceCounts>): number {
  return sources.filter((row) => (row.inserted || 0) + (row.updated || 0) > 0).length;
}

/**
 * Write-share as a percentage of the sources the visit recorded, one decimal, or null when it recorded none.
 * Denominator is the recorded sources, not `sources_attempted`: a source attempted but never recorded (a
 * quarantined skip, a board turned away before the fetch) wrote nothing and would only dilute the number.
 */
export function writeSharePct(sources: ReadonlyArray<SourceCounts>): number | null {
  if (sources.length === 0) return null;
  return Math.round((countSourcesWithWrite(sources) / sources.length) * 1000) / 10;
}
