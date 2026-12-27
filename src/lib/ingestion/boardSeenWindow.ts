/**
 * Board liveness: is this job's board known to have been read inside the window?
 *
 * ONE PREDICATE, ONE PLACE (24 Dec 2026). Four things used to answer "was this row seen recently" by reading
 * `jobs.last_seen_at`, and the board-seen flag freezes that column for every board it reads completely. An
 * exemption written against a column the flag stops moving is an exemption the flag silently disables, so the
 * question is asked here instead, in the same words the SQL shield uses:
 *
 *   NOT EXISTS (select 1 from public.job_board_seen b
 *                where b.source_id = j.source_id and b.seen_at >= now() - interval '7 days')
 *
 * is the shield in `job_expiry_candidates` (supabase/migrations/20261223a_job_board_seen_and_expiry_candidates.sql),
 * and `boardSeenWithinWindow` below is its client-side twin. They must agree on the window, which is why
 * BOARD_SEEN_WINDOW_DAYS is exported rather than written out at each call site.
 *
 * `last_seen_at` is NOT replaced. It stays the only per-row freshness signal a non-ATS source has, and the only
 * signal any row has when its board carries no row at all - which is every row while the flag is off. That is why
 * every helper here falls back to it rather than answering "not fresh" for a row it knows nothing about.
 *
 * Two writers, one column (worth knowing before reading it): scripts/ingest.ts stops stamping `last_seen_at` for a
 * board it read completely, but scripts/board-ingest.ts stamps it directly on upsert. So after the flag is on the
 * column is frozen per writer, not globally, and a row last touched by board-ingest looks fresher than one last
 * touched by ingest.ts.
 */

/** The window, in days, shared with the SQL shield. Change one, change both. */
export const BOARD_SEEN_WINDOW_DAYS = 7;

/**
 * The flag, and the same reading of it that scripts/ingest.ts uses.
 *
 * Duplicated rather than imported because importing ingest.ts into cleanup.ts would run the whole ingest module to
 * read one variable. The name and the rule are the contract: `INGEST_BOARD_SEEN` is on only when it says exactly
 * 'true'. test-cleanup-board-seen-gate.ts asserts the two readings agree, so this copy cannot drift silently.
 */
export const BOARD_SEEN_FLAG = 'INGEST_BOARD_SEEN';
export function boardSeenFlagOn(value: string | undefined | null): boolean {
  return (value ?? '').trim().toLowerCase() === 'true';
}

/** A board's last complete read, keyed by `jobs.source_id`. Holds only rows inside the window. */
export type BoardSeenIndex = ReadonlyMap<string, string>;

/** Whether a board row inside the window counts as a fresh sighting for this source. */
export function boardSeenWithinWindow(
  sourceId: string | null | undefined,
  index: BoardSeenIndex | undefined | null,
  nowIso: string,
  days: number = BOARD_SEEN_WINDOW_DAYS
): boolean {
  if (!sourceId || !index || index.size === 0) return false;
  const seenAt = index.get(sourceId);
  if (!seenAt) return false;
  const seen = Date.parse(seenAt);
  const now = Date.parse(nowIso);
  if (!Number.isFinite(seen) || !Number.isFinite(now)) return false;
  return now - seen <= days * 24 * 3600 * 1000;
}

/** The cutoff a board row has to beat: `now - days`. Used by the loader so the query and the check agree. */
export function boardSeenCutoffIso(nowIso: string, days: number = BOARD_SEEN_WINDOW_DAYS): string {
  const now = Date.parse(nowIso);
  if (!Number.isFinite(now)) return nowIso;
  return new Date(now - days * 24 * 3600 * 1000).toISOString();
}

/**
 * A fresh sighting of this job, from whichever signal can prove one.
 *
 * Board liveness first, because it is the signal the flag keeps moving; `last_seen_at` second, because it is the
 * only signal that exists for a row whose board has no row - non-ATS sources, or every row while the flag is off.
 * A row with neither is not fresh, and the callers treat that as "no proof of life", which is what it is.
 */
export function freshSighting(
  job: { source_id?: string | null; last_seen_at?: string | null },
  ctx: { boardSeen?: BoardSeenIndex; unseenCutoff: string; boardSeenNow?: string }
): boolean {
  if (ctx.boardSeen && ctx.boardSeen.size > 0) {
    if (boardSeenWithinWindow(job.source_id, ctx.boardSeen, ctx.boardSeenNow ?? new Date().toISOString())) return true;
  }
  return !!job.last_seen_at && job.last_seen_at >= ctx.unseenCutoff;
}
