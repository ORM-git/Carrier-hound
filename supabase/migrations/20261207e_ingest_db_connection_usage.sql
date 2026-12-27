-- Read-only helper for the ingest.yml pre-flight guard. Owner-run. No table changes.
-- PRE-CHECK: select to_regprocedure('public.ingest_db_connection_usage()');  -- expect NULL
-- ROLLBACK:  drop function if exists public.ingest_db_connection_usage();
set lock_timeout = '3s';

create or replace function public.ingest_db_connection_usage()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'in_use', (select count(*) from pg_stat_activity where backend_type = 'client backend' and pid <> pg_backend_pid()),
    'max_connections', current_setting('max_connections')::int,
    'reserved', current_setting('superuser_reserved_connections')::int
  );
$$;

revoke all on function public.ingest_db_connection_usage() from public, anon, authenticated;
grant execute on function public.ingest_db_connection_usage() to service_role;

-- POST-CHECK (as service_role): select public.ingest_db_connection_usage();
