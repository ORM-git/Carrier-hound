/**
 * The pool total, recorded in the ingest run row instead of counted on every feed request.
 *
 * One number only: the active total. Filtered counts are estimates by design and need no cache, and a
 * per-scope count would be ten countries plus ten categories at about 1.6 s each, which is twenty minutes
 * of counting to save a minute of counting.
 *
 * A failed count is stored as null, never 0: "we could not count" and "there are no jobs" must not look
 * the same to anything that reads this later.
 */
export interface FeedTotals {
  counts: Record<string, number | null>;
  computed_at: string;
}

export function buildFeedTotals(count: number | null | undefined, now: Date = new Date()): FeedTotals {
  return {
    counts: { all: typeof count === 'number' && Number.isFinite(count) ? count : null },
    computed_at: now.toISOString(),
  };
}
