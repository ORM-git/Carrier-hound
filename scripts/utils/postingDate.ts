/**
 * A row's posting date, and the one rule the ingest lanes share about it: it never moves FORWARD.
 *
 * Owner, 15 Dec 2026. Measured live that day on page 1 of the feed: 22 of 50 rows carried a posted_at
 * later than their own first_seen_at, by 119-165 hours - a job first seen seven days ago claiming it had
 * been posted three hours ago, because a later ingest wrote its own date over the stored one. That date
 * feeds the recency factor of the match score (100 * 0.5^(hours/72)), so a re-stamped row scores as if it
 * were brand new, which is how half a feed reached the top of the curve.
 *
 * scripts/scraper/engine.py carries the same rule for the Python lane (`a row's posting date never moves
 * FORWARD`, d581d6c18). This module is the TS lane's half of it. It lives here rather than in ingest.ts so
 * that the provenance guard in test-first-seen-provenance.ts keeps its meaning: ingest.ts still never names
 * first_seen_at except through the lookup columns exported below, and never in a write payload.
 */

/**
 * Stored columns the clamp reads. They are not compared: they only widen the identity lookup's select, so
 * the clamp costs no extra query.
 */
export const POSTING_DATE_LOOKUP_COLUMNS = ["posted_at", "first_seen_at"];

/** An instant from a timestamp the payload, Postgres or a source may each express differently; null when unparseable. */
function instantOf(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const t = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isNaN(t) ? null : t;
}

/**
 * The posting date an update may write, given the row it is updating.
 *
 * - A later date than the stored one is dropped: the stored date is kept, so a re-ingest cannot re-stamp a
 *   row as freshly posted.
 * - A genuinely older date is honoured: a source correcting itself moves the row DOWN the feed, which is the
 *   safe direction.
 * - A row with no stored date takes the incoming one, unless that date is later than the moment we first saw
 *   the row - nothing we learn later can make a row fresher than that.
 * - An unknown source date is left alone: buildJobUpdatePayload omits the column entirely, so a known date is
 *   never erased.
 *
 * With no stored row to compare against (a plain identity lookup that did not ask for these columns) the item
 * passes through unchanged, which is the behaviour every write had before this rule.
 */
export function clampPostingDate(item: any, row: Record<string, unknown> | undefined): any {
  if (!row) return item;
  const incoming = instantOf(item.posted_at);
  if (incoming === null) return item;
  const stored = instantOf(row.posted_at);
  if (stored !== null) return incoming > stored ? { ...item, posted_at: row.posted_at } : item;
  const firstSeen = instantOf(row.first_seen_at);
  return firstSeen !== null && incoming > firstSeen ? { ...item, posted_at: row.first_seen_at } : item;
}
