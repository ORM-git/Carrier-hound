-- Stored category counts: the row /api/jobs/categories already reads and cannot find (29 Dec 2026).
--
-- WHAT IS ALREADY SHIPPED. The reader half landed on 28 Dec and is in production:
-- src/lib/cache/categoryCountSnapshot.ts reads this table, and src/app/api/jobs/categories/route.ts:116 calls it BEFORE
-- the RPC, keeping job_category_counts as the fallback. The table was never created, so that read fails, the reader
-- returns null by design, and the RPC answers - on every request. This migration is the missing half.
--
-- WHY THE COUNTS ARE STORED. public.job_category_counts(null, null) aggregates the whole active corpus to produce 23
-- rows: 380 calls, mean 2,703 ms, max 16,685 ms (pg_stat_user_functions, 28 Dec 2026), about 17 minutes of database time
-- for a list that changes only when the corpus changes. VACUUM (ANALYZE) public.jobs on 29 Dec took the heap fetches from
-- 52,100 to 308 and the buffer traffic down 75-80%, and the warm wall time moved only from 490 ms to 421 ms - so the
-- remaining cost is CPU over ~370,000 rows, and no maintenance removes it. The counts are derived and reader-independent,
-- so they are computed once after an ingest and read as one primary-key lookup.
--
-- THIS TABLE IS SHAPED BY THE READER, NOT THE OTHER WAY ROUND. The reader is in production and it already has an opinion:
--   .from("job_category_count_snapshot").select("rows, computed_at").eq("country_code", cc).eq("job_type", jt).maybeSingle()
-- so the primary key is exactly that pair, `rows` is the array it parses, and `computed_at` is the column it compares
-- against CATEGORY_SNAPSHOT_FRESH_MS. An absent parameter is the empty string, never NULL: a primary key cannot hold NULL,
-- and ('','') is the pair the drawer opens with.
--
-- WHAT THIS DOES NOT COVER. Only the unfiltered pair ('','') is written, because that is the whole-corpus aggregate.
-- A country or job-type pair stays on the RPC, where an existing index already restricts the work to that country's rows
-- (idx_jobs_active_country_category, and jobs_active_country_jobtype_lower_idx for country + job type, whose partial
-- predicate IS the function's filter). Adding those pairs later is more rows of this same shape, not a schema change -
-- do not anticipate them here.
--
-- THE WRITER IS scripts/refresh-category-counts.ts. Read its header before changing either half.
--
-- REPRODUCE, DO NOT TIDY - the two shapes that look cleaner and are worse:
--   * truncate + insert: there is a window where the drawer's opening request reads an empty table.
--   * delete + insert outside a transaction: same window, and two overlapping ingests can interleave into a partial set.
-- One `insert ... on conflict (country_code, job_type) do update` has no window: a reader sees the previous complete row
-- or the new complete row, and a second writer overwrites the same key instead of adding a second version of the truth.
--
-- ROLLBACK (commented, never executed):
--   drop table if exists public.job_category_count_snapshot;
-- Dropping the table is the whole rollback. It is a cache, nothing references it, and an absent row means the route falls
-- back to job_category_counts - the exact answer, slower. No code change is needed either way.
-- =============================================================================

create table if not exists public.job_category_count_snapshot (
  country_code text not null default '',
  job_type     text not null default '',
  -- Exactly the output of job_category_counts: [{ "category": ..., "job_count": ... }].
  rows         jsonb not null,
  -- The sum of job_count, stored so the writer's shrink guard compares against the row it would replace rather than
  -- against a constant, and so an operator can see what the counts claim without parsing the array.
  total_jobs   bigint not null default 0,
  -- The column the reader checks against CATEGORY_SNAPSHOT_FRESH_MS (6 h). Past it the reader ignores this row and the
  -- RPC answers, which is the right direction: a refresh that has stopped ages out instead of serving stale numbers.
  computed_at  timestamptz not null default now(),
  -- UTF-8 bytes of `rows` as the writer measured them, so the size ceiling is a column check rather than a function call.
  payload_bytes integer not null default 0,
  constraint job_category_count_snapshot_pkey primary key (country_code, job_type),
  constraint job_category_count_snapshot_rows_is_array check (jsonb_typeof(rows) = 'array'),
  constraint job_category_count_snapshot_total_nonnegative check (total_jobs >= 0),
  -- Today's 23 categories come to about 1 KB. A row near this ceiling means the category vocabulary changed shape, not
  -- that the cache needs a bigger box. Same reasoning as job_function_facet_snapshot_size.
  constraint job_category_count_snapshot_size check (payload_bytes <= 65536)
);

comment on table public.job_category_count_snapshot is
  'Stored public.job_category_counts() output, one row per (country_code, job_type). Only the unfiltered pair (empty country, empty job type) is written today, by scripts/refresh-category-counts.ts after an ingest. Read by /api/jobs/categories before it calls the RPC; an absent, unreadable or older-than-6h row means the RPC answers.';

-- No second index: the only read is the primary key, and a write replaces that same key.
alter table public.job_category_count_snapshot enable row level security;
-- A cache is not a table any client reads: no policy grants a browser or a signed-in reader a way in. The route reads it
-- with the service-role client, which is the only grant.
revoke all on public.job_category_count_snapshot from public, anon, authenticated;
grant select, insert, update on public.job_category_count_snapshot to service_role;
