-- Single-row cache of the job-function facet counts (23 Dec 2026).
--
-- The job function sheet needs two different things. The VOCABULARY (19 categories, 85 sections, 288 pills) is a
-- definition: it lives in the repo, it does not depend on the corpus, and serving it costs nothing. The COUNTS are
-- derived - how many live jobs sit under each section and pill - and counting them is a GROUP BY over the whole jobs
-- table: measured live 23 Dec 2026 at 9.2-9.8s on a cold colo, which is what every reader of a cold facets read paid.
--
-- The counts change when the corpus changes and are the same for every reader, so they are computed once, after an
-- ingest run, and stored in this one row. That is the same shape and the same reasoning as public.radar_aggregate_cache:
-- a reader does one primary-key read, and when the row is absent the sheet is served from the definition alone rather
-- than with wrong counts or after a nine-second scan.
--
-- `rows` is exactly the output of public.job_function_facet_counts(null, null): category, section, pill, jobs.

-- ROLLBACK (commented, never executed):
--   drop table if exists public.job_function_facet_snapshot;
-- Dropping the table is the whole rollback: it is a cache, nothing references it, and an absent row means the route
-- serves the curated tree without counts. Turning JOB_FUNCTION_TAXONOMY_STATIC off is the other half and is a flag
-- change, not a schema one.
-- =============================================================================

create table if not exists public.job_function_facet_snapshot (
  id smallint primary key default 1,
  rows jsonb not null,
  row_count integer not null default 0,
  payload_bytes integer not null default 0,
  computed_at timestamptz not null default now(),
  -- One row, by construction: id is pinned, so a second writer overwrites the same row instead of adding a second
  -- version of the truth for a reader to pick between.
  constraint job_function_facet_snapshot_single_row check (id = 1),
  constraint job_function_facet_snapshot_rows_is_array check (jsonb_typeof(rows) = 'array'),
  -- The same ceiling radar_aggregate_cache uses. Today's 288 pills plus their sections come to a few tens of KB, so a
  -- row near this cap means the vocabulary changed shape, not that the cache needs a bigger box.
  constraint job_function_facet_snapshot_size check (payload_bytes <= 262144)
);

comment on table public.job_function_facet_snapshot is
  'Single-row cache (id = 1) of public.job_function_facet_counts(null, null), rebuilt by scripts/refresh-job-function-facets.ts after an ingest run. Read by /api/jobs/job-functions when JOB_FUNCTION_TAXONOMY_STATIC is on; an absent row means serve the curated tree without counts.';

alter table public.job_function_facet_snapshot enable row level security;
-- A cache is not a table any client reads: no policy grants a browser or a signed-in reader a way in, and the only
-- grant is the service role the refresh job runs as.
revoke all on public.job_function_facet_snapshot from public, anon, authenticated;
grant select, insert, update on public.job_function_facet_snapshot to service_role;
