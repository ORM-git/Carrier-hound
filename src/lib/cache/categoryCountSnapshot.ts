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
