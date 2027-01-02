/**
 * The category counts as one stored row per (country, job type), read instead of computed (28 Dec 2026).
 *
 * `public.job_category_counts(p_country_code, p_job_type)` is a GROUP BY over `jobs_public`, and the plan it gets
 * depends entirely on its parameters. The repo already recorded the good case and the reason for it
 * (`20261212d_jobs_category_index.sql`): with a country, Postgres runs `Index Only Scan using
 * idx_jobs_active_country_category under GroupAggregate, Index Cond: (country_code = 'IN')`. **With
 * `p_country_code is null` - which is what the drawer opens with - that index cannot serve the predicate
 * `(p_country_code is null or ...)`, so the most common request is a full scan over the corpus by construction.**
 *
 * What production actually does (28 Dec 2026, pg_stat_user_functions): **380 calls, mean 2,703 ms, max 16,685 ms** -
 * about 17 minutes of database time. The 9.2-9.8 s the job-function facet snapshot migration records
 * (`20261223c_job_function_facet_snapshot.sql`) is a measurement from 23 Dec and is roughly three times this mean, so it
 * describes that day rather than today. Both numbers say the same thing about the shape - a whole-corpus group-by on a
 * request path - and the mean is the one to quote.
 *
 * The counts are derived, reader-independent, and change only when the corpus changes - the identical reasoning that
 * made `job_function_facet_snapshot` a single stored row. This module is the reader half of that same shape: the
 * writer and the table are the SQL lane's, and the RPC stays as the fallback whenever the row is absent, unreadable or
 * stale, so a snapshot that is missing is never a reason to answer with no categories.
 *
 * Expected table (the SQL lane owns the DDL; this is the shape this reader asks for):
 *   create table public.job_category_count_snapshot (
 *     country_code text not null default '',
 *     job_type     text not null default '',
 *     rows         jsonb not null,          -- [{ category, job_count }], the output of job_category_counts(...)
 *     computed_at  timestamptz not null default now(),
 *     primary key (country_code, job_type)
 *   );
 * An absent parameter is the empty string, not NULL: a primary key cannot hold NULL, and '' is the pair the drawer
 * opens with.
 */

export const CATEGORY_COUNT_SNAPSHOT_TABLE = "job_category_count_snapshot";

/**
 * How old a stored row may be and still answer. The counts move only when an ingest writes jobs, and an ingest that
 * changed the corpus by more than rounding is not a several-times-an-hour event - so six hours is generous, and past it
 * the RPC answers rather than a number that has quietly stopped describing the corpus.
 */
export const CATEGORY_SNAPSHOT_FRESH_MS = 6 * 60 * 60 * 1000;

export interface CategoryCountRow {
  category: string | null;
  job_count: number | string | null;
}

export interface CategoryCountSnapshot {
  rows: CategoryCountRow[];
  computedAt: number;
}

/**
 * The stored counts for one pair, or null when there is nothing usable to answer with.
 *
 * Every failure answers null rather than throwing: the caller's fallback is the RPC it used before this module existed,
 * and a cache that cannot be read must never become "this corpus has no categories".
 */
export async function readCategoryCountSnapshot(
  supabase: any,
  countryCode: string | null,
  jobType: string | null,
  now: number = Date.now(),
): Promise<CategoryCountSnapshot | null> {
  try {
    const { data, error } = await supabase
      .from(CATEGORY_COUNT_SNAPSHOT_TABLE)
      .select("rows, computed_at")
      .eq("country_code", countryCode ?? "")
      .eq("job_type", jobType ?? "")
      .maybeSingle();
    if (error || !data) return null;
    const rows = Array.isArray(data.rows) ? (data.rows as CategoryCountRow[]) : null;
    if (!rows || rows.length === 0) return null;
    const computedAt = Date.parse(String(data.computed_at ?? ""));
    if (!Number.isFinite(computedAt) || now - computedAt > CATEGORY_SNAPSHOT_FRESH_MS) return null;
    return { rows, computedAt };
  } catch {
    return null;
  }
}

/**
 * Whether the stored counts are worth rebuilding (29 Dec 2026).
 *
 * The same two reasons the facet snapshot uses, and the same order, so the two gates read alike:
 *   - `data-moved`: the newest completed ingest finished after this row was computed. Every count in it comes from rows an
 *     ingest wrote, so that is the only thing that can change the numbers.
 *   - `over-age`: the row is older than CATEGORY_SNAPSHOT_FRESH_MS. The corpus can move without an ingest (cleanup, the
 *     expiry gate, a manual write), so age is its own reason rather than a fallback.
 * A skip needs both to be false, and a skip is a successful run: the row already says everything the ingest table can.
 *
 * The freshness bound is this module's own (6 h), not the facet snapshot's 12 h, which is why this is a separate function
 * rather than a reuse of facetSnapshotRefreshNeeded - that one hard-codes its own bound.
 */
export type CategorySnapshotRefreshReason =
  | "no-snapshot"
  | "unreadable-computed-at"
  | "data-moved"
  | "over-age"
  | "fresh";

export function categorySnapshotRefreshNeeded(args: {
  hasSnapshot: boolean;
  computedAt?: string | null;
  newestIngestFinishedAt?: string | null;
  now?: number;
}): { refresh: boolean; reason: CategorySnapshotRefreshReason } {
  if (!args.hasSnapshot) return { refresh: true, reason: "no-snapshot" };
  const now = typeof args.now === "number" && Number.isFinite(args.now) ? args.now : Date.now();
  const computedAt = Date.parse(String(args.computedAt ?? ""));
  if (!Number.isFinite(computedAt)) return { refresh: true, reason: "unreadable-computed-at" };
  const ingestAt = Date.parse(String(args.newestIngestFinishedAt ?? ""));
  if (Number.isFinite(ingestAt) && ingestAt > computedAt) return { refresh: true, reason: "data-moved" };
  if (now - computedAt > CATEGORY_SNAPSHOT_FRESH_MS) return { refresh: true, reason: "over-age" };
  return { refresh: false, reason: "fresh" };
}

/** The ratio a refresh's total may fall to before the writer refuses it. Same default as the facet snapshot's guard. */
export const CATEGORY_SNAPSHOT_MIN_TOTAL_RATIO = 0.8;

/**
 * Whether a refresh should refuse to write (29 Dec 2026).
 *
 * The damage overlapping ingest runs actually do is not corruption - the write is one row - it is a count taken from a
 * half-loaded corpus. Two runs mid-flight is exactly when an aggregate can see a partially written table, and a written
 * half-count blanks the category list for up to the freshness bound, while a refused write is invisible to readers.
 *
 * Compared against the row this write would replace, never against a constant: the corpus grows and shrinks legitimately,
 * and a fixed floor would either refuse real growth or accept real loss.
 *
 * An incoming total of zero is always refused, whatever the ratio: an empty count would make the drawer offer no
 * categories at all, which is the failure this cache exists to prevent.
 */
export function categoryCountShrinkRefused(args: {
  previousTotal: number | null;
  incomingTotal: number;
  ratio: number;
}): boolean {
  const incoming = Number(args.incomingTotal);
  if (!Number.isFinite(incoming) || incoming <= 0) return true;
  const previous = args.previousTotal;
  if (previous === null || !Number.isFinite(previous) || previous <= 0) return false;
  return incoming < previous * args.ratio;
}

/**
 * Whether a refresh can see its own write (30 Dec 2026).
 *
 * A rebuild step that runs and writes nothing looks identical to one that works: the job goes green, the row is stale,
 * and the only surface that would notice is a reader seeing yesterday's counts. So the script reads the row back after
 * the upsert and fails the run when the row it finds is not the row it just wrote - same timestamp, same total. It is
 * two small fields and no payload, so the check costs one read.
 *
 * Pure on purpose: the decision is testable offline, and the script keeps only the I/O.
 */
export function snapshotWriteVisible(args: {
  /** The `computed_at` this run wrote. */
  writtenAt: string;
  /** The `total_jobs` this run wrote. */
  writtenTotal: number;
  /** What the read-back found, or null when there is no row at all. */
  stored: { computedAt: string | null; total: number | null } | null;
}): { ok: boolean; reason: string } {
  const stored = args.stored;
  if (!stored) return { ok: false, reason: "no row after the write" };
  const want = Date.parse(args.writtenAt);
  const got = stored.computedAt ? Date.parse(stored.computedAt) : NaN;
  if (!Number.isFinite(want) || !Number.isFinite(got) || got !== want) {
    return { ok: false, reason: `computed_at is ${stored.computedAt ?? "null"}, not the ${args.writtenAt} this run wrote` };
  }
  if (stored.total !== args.writtenTotal) {
    return { ok: false, reason: `total_jobs is ${stored.total ?? "null"}, not the ${args.writtenTotal} this run wrote` };
  }
  return { ok: true, reason: "the row this run wrote is the row the route reads" };
}

/**
 * One more read when the first read-back failed (2 Jan 2027).
 *
 * The workflow job-function-facets-refresh.yml failed on its scheduled ticks for two days with "the write is not visible
 * on read-back", and the write had in fact landed: the read that proves it was a single REST call, and a failed read is
 * not an absent row. `readStored` answered null for an error, a timeout, an empty answer and a missing row alike, so a
 * transient read failure failed the run while the row on disk was correct - the next tick found it fresh, skipped, and
 * the workflow went green with nothing changed. That is the streak, and it needs no replica and no cache to explain.
 *
 * So a read-back that fails is read once more before the run is called failed, and the error travels with the answer so
 * a real read failure is still loud. A read that succeeds and finds no row, or a different row, is not retried: those
 * are the answers the guard exists to refuse.
 */
export async function readBackOnce<T>(
  read: () => Promise<{ value: T; error: string | null }>,
): Promise<{ value: T; error: string | null; attempts: number }> {
  const first = await read();
  if (!first.error) return { ...first, attempts: 1 };
  const second = await read();
  return { ...second, attempts: 2 };
}

/**
 * What a run says when it could not read the stored row and so has no previous total to guard against (2 Jan 2027).
 *
 * The gate read answers "skip or refresh". When it fails, the run refreshes - which is right, because an unreadable row
 * is not evidence that the counts are current - but it also loses the only number the shrink guard compares against, so
 * that run can write a total far below the stored one and nothing refuses it. That is the same defect class as a
 * read-back that turns an error into "no row": a guard that silently stops guarding. The fix is not to refuse the
 * write (that would stop the run that repairs a missing row) but to say it, in the run's own output, every time.
 */
export function shrinkGuardOffNotice(attempts: number, error: string): string {
  return (
    `category counts: the stored row could not be read after ${attempts} attempt(s) (${error}); ` +
    `running WITHOUT the shrink guard - this run can write a total far below the stored one and nothing will refuse it`
  );
}
