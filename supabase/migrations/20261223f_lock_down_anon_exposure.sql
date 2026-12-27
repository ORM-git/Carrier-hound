-- Close the anon exposure the default ACL created: one writable backup table, two read functions, four bookkeeping tables
-- 23 Dec 2026
--
-- Why this file exists. Supabase's default privileges in this database grant anon and authenticated EXECUTE on every
-- function and SELECT/INSERT/UPDATE/DELETE/TRUNCATE on every table created in public (pg_default_acl, role postgres,
-- schema public). RLS is what is supposed to gate the tables, and a revoke in the creating file is what gates the
-- functions. Three things fell through that:
--
--   1. job_descriptions_free_text_backup_20261223 - created 23 Dec as a snapshot before the softgarden free-text
--      backfill. It was created without RLS, so anon holds SELECT, INSERT, UPDATE and DELETE on its 864 rows with the
--      public key. This is the only live write hole in the list and it is the reason this file exists.
--   2. job_category_counts(text, text) and radar_location_groups() - both SECURITY DEFINER, both created by a
--      migration that revokes from PUBLIC, which does not remove the explicit anon and authenticated grants the
--      default ACL added. Both are read-only aggregates, but SECURITY DEFINER means they read as postgres.
--   3. Four backfill bookkeeping tables with RLS off: jobs_backfill_watermark, jobs_country_backfill_snapshot,
--      jobs_country_name_map, salary_backfill_20261210_undo. Read-only in practice (anon holds SELECT only) and
--      holding no personal data, but open.
--
-- None of the six tables is referenced anywhere in src/. They are backfill artifacts, so enabling RLS with no
-- policies costs nothing at runtime: service_role carries BYPASSRLS and every writer here is a service-role script.
--
-- On the two functions: the radar route builds its client from SUPABASE_SERVICE_ROLE_KEY || NEXT_PUBLIC_SUPABASE_ANON_KEY
-- (src/app/api/radar/route.ts:89), so an anon key is only used when the service role key is missing. In that state the
-- route cannot write the aggregate row either (hasServiceRole is false), so it is already degraded. Revoking makes it
-- fail at the RPC instead of quietly returning a stale aggregate, which is the better failure.
--
-- The revokes use the exact form scripts/test-sql-function-grant-policy.ts looks for: `revoke execute on function
-- public.<name>` after the create. `revoke all on function` reads the same to Postgres and does not satisfy that grep,
-- which is why 20261223b had to be corrected to this form.
--
-- Nothing here creates a function, so the grant policy has nothing to check. Nothing here creates an index.
--
-- ROLLBACK (manual): GRANT SELECT, INSERT, UPDATE, DELETE ON the six tables TO anon, authenticated;
-- ALTER TABLE ... DISABLE ROW LEVEL SECURITY; and GRANT EXECUTE ON the two functions TO anon, authenticated;
-- That restores the exact pre-file state, which is the state described above.

-- 1. The writable backup table: RLS on with no policies, and the grants removed as well.
--
-- Guarded on the object's existence, because this table has no migration. It was created ad hoc by the backfill lane
-- on 23 Dec as a snapshot before the softgarden free-text backfill, so a database rebuilt from supabase/migrations/
-- will never have it and a lock-down file must be a no-op there rather than a failure. That absence is itself the
-- finding: a production table that no migration creates is the same drift the payment_orders note records, and it is
-- why the guard is here instead of an unguarded statement. Once the backfill is settled the table should be dropped
-- and this block deleted with it.
do $backup_guard$
begin
  if to_regclass('public.job_descriptions_free_text_backup_20261223') is not null then
    execute 'alter table public.job_descriptions_free_text_backup_20261223 enable row level security';
    execute 'revoke all on table public.job_descriptions_free_text_backup_20261223 from public, anon, authenticated';
  end if;
end
$backup_guard$;

-- 2. The two SECURITY DEFINER read functions: anon and authenticated lose EXECUTE, service_role keeps it.
revoke execute on function public.job_category_counts(text, text) from public, anon, authenticated;
grant execute on function public.job_category_counts(text, text) to service_role;

revoke execute on function public.radar_location_groups() from public, anon, authenticated;
grant execute on function public.radar_location_groups() to service_role;

-- 3. The four read-only bookkeeping tables: RLS on with no policies, the same shape rate_limits, webhook_events,
--    failed_events, error_events, promo_codes and pricing_offers already use.
-- Guarded for the same reason as the backup table above: none of the four has a migration either, so a database
-- rebuilt from supabase/migrations/ will not have them and this file must be a no-op there rather than a failure.
-- Four production tables that no migration creates is the drift, not the guard.
do $bookkeeping_guard$
declare
  t text;
begin
  foreach t in array array[
    'public.jobs_backfill_watermark',
    'public.jobs_country_backfill_snapshot',
    'public.jobs_country_name_map',
    'public.salary_backfill_20261210_undo'
  ] loop
    if to_regclass(t) is not null then
      execute format('alter table %s enable row level security', t);
    end if;
  end loop;
end
$bookkeeping_guard$;
