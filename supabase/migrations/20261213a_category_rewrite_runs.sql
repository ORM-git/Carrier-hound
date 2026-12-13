-- A record for every bulk rewrite that moves jobs between categories.
--
-- Why this exists: on 13 Dec the 'other' bucket read 214,138 against a 239,130 measurement taken eleven hours earlier,
-- and nothing could attribute the ~28,600-row drop. The category rules account for ~0.1% of that bucket, so the
-- classifier did not do it; job_lifecycle_events is empty, row_change_history holds no jobs rows, admin_audit_log
-- records only PII reads, and scripts/backfill-job-category.ts writes its audit CSV to the runner's disk and nothing
-- else. A category count is only as trustworthy as the events that move it, and a rewrite with no record is
-- indistinguishable from a bad measurement.
--
-- One row per run, written by the script itself: what ran (script + commit), over what (mode, limit, start-after),
-- how much it looked at, how much it changed, and the distribution before and after. No triggers and no per-row log:
-- a pass over 30,000 rows must not write 30,000 audit rows.

create table if not exists public.category_rewrite_runs (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running' check (status in ('running', 'completed', 'failed')),
  actor text not null,
  commit_sha text,
  mode text not null check (mode in ('dry', 'apply')),
  classifier text not null default 'detectCategory(title)',
  start_after uuid,
  row_limit integer,
  rows_considered bigint,
  rows_changed bigint,
  before_counts jsonb,
  after_counts jsonb,
  destination_counts jsonb,
  error text
);

comment on table public.category_rewrite_runs is
  'One row per bulk category rewrite (scripts/backfill-job-category.ts). Written by the script, not by triggers.';

create index if not exists category_rewrite_runs_started_at_idx
  on public.category_rewrite_runs (started_at desc);

alter table public.category_rewrite_runs enable row level security;
revoke all on public.category_rewrite_runs from anon, authenticated;
grant all on public.category_rewrite_runs to service_role;

-- ==============================================================================
-- ROLLBACK (run manually as one autocommit statement; this migration is additive)
-- ==============================================================================
-- The table holds bookkeeping written by scripts/backfill-job-category.ts. Dropping it loses the record of past
-- rewrites, so take a copy first if any run has been recorded:
--   -- copy out:  create table public.category_rewrite_runs_keep as select * from public.category_rewrite_runs;
--   -- undo:      drop table if exists public.category_rewrite_runs;
-- Nothing else references the table: no foreign keys point at it, no function reads it, and the backfill treats a
-- missing table as "not recorded" and carries on.

