/**
 * What a shard's coverage line is allowed to claim about a source.
 *
 * Row 324: `sources_with_rows` counted `fetched > 0`, and the run report printed that number as "returned rows". A
 * source that answered with rows and wrote none - a board whose postings were all already stored, a parser that
 * produced nothing writable, a write that failed after the fetch - was therefore reported as productive, and the line
 * read beside `jobs: fetched N, written M` invited exactly the wrong comparison. "Returned" and "wrote" are two
 * different questions and the coverage line now answers both.
 */
export interface SourceCoverageRow {
  fetched?: number | null;
  inserted?: number | null;
  updated?: number | null;
  /** The report's own per-source shape, which folds inserted and updated into one number. */
  written?: number | null;
}

/** Sources that answered with at least one row. Says nothing about whether anything was stored. */
export function countSourcesFetched(rows: readonly SourceCoverageRow[]): number {
  return rows.filter((row) => (row.fetched || 0) > 0).length;
}

/** Sources that put at least one row into the corpus. This is the number "returned rows" was standing in for. */
export function countSourcesWritten(rows: readonly SourceCoverageRow[]): number {
  return rows.filter((row) => {
    const written = typeof row.written === "number" ? row.written : (row.inserted || 0) + (row.updated || 0);
    return written > 0;
  }).length;
}
