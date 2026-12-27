-- ============================================================================
-- Migration: 20261202d_lockdown_backup_and_progress_tables.sql
-- Purpose:   2 Dec 2026 audit (block A): ad hoc backup and map tables and the backfill progress tables had anon and
--            authenticated table grants. repair_645_backfill_progress and canonical_dedupe_hash_backfill_progress were
--            created without ENABLE ROW LEVEL SECURITY. user_events is service-role only by design; make sure the
--            default Supabase privileges do not leave anon/authenticated grants on it.
-- Status:    The backup/map tables and repair_645_backfill_progress were ALREADY locked down on prod by the owner on
--            2 Dec 2026 (same predicate). Idempotent. Tables that do not exist are skipped.
-- Effect:    ENABLE ROW LEVEL SECURITY and REVOKE ALL from PUBLIC, anon, authenticated. service_role and the table
--            owner keep access. No data change. No app or client code reads these tables (checked 2 Dec).
-- Rollback:  GRANT ALL ON TABLE public.<table> TO anon, authenticated;  (not recommended)
-- ============================================================================
do $$
declare r record;
begin
  for r in
    select c.oid::regclass as tbl
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and ( c.relname in ('repair_645_backfill_progress', 'canonical_dedupe_hash_backfill_progress', 'user_events')
         or c.relname ~ '(^|_)backup(_|$)'
         or c.relname ~ '^(country_iso3_map|country_name_map|jobs_country_backfill2?)_20261202$' )
  loop
    execute format('alter table %s enable row level security', r.tbl);
    execute format('revoke all on table %s from public, anon, authenticated', r.tbl);
  end loop;
end $$;
