-- ============================================================================
-- Migration: 20261106m_reindex_maintenance.sql
-- STATUS: APPLIED IN PRODUCTION, BUT NOT WITH THIS BODY.
--   public.reindex_bloated_indexes(integer, boolean) exists in production from an
--   earlier apply of this file, and the body it carries still rebuilds. The
--   report-only body below takes effect only when this file is re-applied by hand
--   in the Supabase SQL editor. That re-apply is the owner's step, done after this
--   card merges, and the stored definition is checked afterwards; nobody else
--   touches this file. The header says so because an edit to a month-old applied
--   migration is invisible to anyone reading the repo.
--
-- Database row #11 (REINDEX maintenance).
--
-- What this does:
--   Creates public.reindex_bloated_indexes(min_size_mb): lists public-schema
--   indexes whose on-disk size is at least min_size_mb, largest first. It is a
--   candidate selector and nothing else - it does not rebuild, lock or write.
--
-- Why it no longer rebuilds (changed 27 Dec 2026):
--   The first version looped over every candidate issuing plain REINDEX INDEX
--   inside one function call. Plain REINDEX takes ACCESS EXCLUSIVE on the
--   table, not the "short write lock" the earlier note described, so a loop
--   over 24 indexes totalling 2.37 GB was minutes of jobs locked for reads as
--   well as writes. The function's 60-second statement_timeout cancelled it,
--   which is why the weekly step failed rather than the feed (run 56,
--   2026-12-20T22:42:35Z).
--   REINDEX CONCURRENTLY is the shape that does not lock, and it cannot run
--   inside a transaction block. Every path this project has to the database
--   wraps statements in one: PostgREST runs each request in a transaction, and
--   the maintainer's SQL editor endpoint does the same (which is why CREATE
--   INDEX CONCURRENTLY has always failed there) and caps a session at 120 s.
--   So the rebuild cannot be automated from either side today. This function
--   stops attempting it and names the work instead. Executing it needs a
--   database connection string in CI or a manual run by someone with direct
--   access - an owner decision that is not made. Until then nothing rebuilds.
--
-- Size threshold: 50 MB (chosen default, not a measured value). The caller
--   passes its own; the weekly cron passes 250 MB as a reporting threshold.
--
-- Scheduling: wired into the weekly retention cron runner
--   (scripts/retention-cron.ts, .github/workflows/retention-cron.yml). It skips
--   the step with a warning only when the function does not exist at all. In
--   production it does exist, carrying the rebuilding body, so the step is called
--   and fails: the caller's 60-second statement_timeout cancels it (run 56,
--   2026-12-20T22:42:35Z), while the workflow run itself reports success. The step
--   stops failing only once this file is re-applied by hand, because the
--   report-only body returns the candidate list instead of rebuilding.
--
-- EXECUTING THE REBUILD (documented step for whoever runs it by hand):
--   1. pick the index:   select * from public.reindex_bloated_indexes(250);
--   2. rebuild it:       reindex index concurrently public.<index_name>;
--      CONCURRENTLY cannot run inside a transaction block: psql -c is fine,
--      a BEGIN block is not.
--   3. after any concurrent rebuild, look for a leftover invalid index:
--        select c.relname from pg_index i
--          join pg_class c on c.oid = i.indexrelid
--         where not i.indisvalid;
--      A failed REINDEX CONCURRENTLY leaves the new index invalid and the old
--      one valid. An invalid index is never chosen by the planner, so dropping
--      it cannot change any query plan, and leaving it costs write overhead on
--      every insert for nothing:
--        drop index concurrently public.<invalid_index_name>;
--      The selector names the original again on its next run.
--
-- Rollback: see the commented block at the bottom.
-- ============================================================================

-- The signature is unchanged, dry_run included: the statement-timeout ALTER in 20261112b names (integer, boolean) and
-- so do both callers, and renaming arguments is how a pin quietly stops applying. That migration is NOT applied - its
-- header says so, and docs/statement-timeouts.md records this function's proconfig as search_path only - so what a
-- rename would strand today is the repo's text and the guard test's exact-signature assertion, not a live setting.
-- dry_run is accepted and has no effect, because the function
-- no longer acts - a caller that passes false gets the same candidate list as one that passes true.
create or replace function public.reindex_bloated_indexes(
  min_size_mb integer default 50,
  dry_run boolean default true
)
returns table(
  schema_name name,
  table_name name,
  index_name name,
  size_bytes bigint,
  size_pretty text
)
language sql
stable
security definer
set search_path = public
as $$
  select n.nspname,
         t.relname,
         i.relname,
         pg_relation_size(i.oid),
         pg_size_pretty(pg_relation_size(i.oid))
    from pg_class i
    join pg_index x on x.indexrelid = i.oid
    join pg_class t on t.oid = x.indrelid
    join pg_namespace n on n.oid = i.relnamespace
   where i.relkind = 'i'
     and n.nspname = 'public'
     and t.relkind in ('r', 'm')
     and pg_relation_size(i.oid) >= min_size_mb::bigint * 1024 * 1024
   order by pg_relation_size(i.oid) desc;
$$;

revoke all on function public.reindex_bloated_indexes(integer, boolean) from public, anon, authenticated;
grant execute on function public.reindex_bloated_indexes(integer, boolean) to service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   drop function if exists public.reindex_bloated_indexes(integer, boolean);
--   then restore the previous version of this file from git if the weekly
--   rebuild attempt is wanted again - it will fail exactly as it did before.
-- ============================================================================
