-- ROLLBACK for 20261223b_jobs_apply_updates_hoist_writable_columns.sql
--
-- This is the exact body public.jobs_apply_updates(jsonb) was running before the hoist, read with
-- pg_get_functiondef on 23 Dec 2026 at 04:45Z (UTC) and pasted here verbatim - not retyped, not reconstructed.
-- Applying this file restores the deployed behaviour: the writable-column set is resolved against
-- information_schema.columns once per row instead of once per call.
--
-- Use it if the hoisted version misbehaves. Nothing else has to change with it: the signature, the return type and
-- the privileges are identical, so this is a drop-in restore.
--
-- After applying, confirm with:
--   select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname = 'public' and p.proname = 'jobs_apply_updates';
-- and check the body contains no `v_all_keys`.

CREATE OR REPLACE FUNCTION public.jobs_apply_updates(p_updates jsonb)
 RETURNS TABLE(job_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_row       jsonb;
  v_id        uuid;
  v_seen      timestamptz;
  v_keys      text[];
  v_writable  text[];
  v_unknown   text[];
  v_set       text;
  v_applied   uuid;
begin
  if p_updates is null or jsonb_typeof(p_updates) <> 'array' then
    raise exception 'jobs_apply_updates: p_updates must be a jsonb array';
  end if;

  for v_row in select value from jsonb_array_elements(p_updates)
  loop
    v_id := (v_row->>'id')::uuid;
    if v_id is null then
      raise exception 'jobs_apply_updates: a row carries no id';
    end if;
    v_seen := (v_row->>'last_seen_at')::timestamptz;
    if v_seen is null then
      raise exception 'jobs_apply_updates: row % carries no last_seen_at, which the race guard needs', v_id;
    end if;

    select array_agg(k order by k) into v_keys
      from jsonb_object_keys(v_row) as k
     where k <> 'id';

    select array_agg(k order by k) into v_writable
      from unnest(coalesce(v_keys, '{}'::text[])) as k
     where exists (
             select 1 from information_schema.columns c
              where c.table_schema = 'public'
                and c.table_name = 'jobs'
                and c.column_name = k
                and c.is_generated = 'NEVER'
           );

    select array_agg(k order by k) into v_unknown
      from unnest(coalesce(v_keys, '{}'::text[])) as k
     where not (k = any (coalesce(v_writable, '{}'::text[])));

    if v_unknown is not null then
      raise exception 'jobs_apply_updates: row % names column(s) that are not writable on public.jobs: %',
        v_id, array_to_string(v_unknown, ', ');
    end if;

    if v_writable is null or array_length(v_writable, 1) is null then
      continue;  -- nothing but the id: no statement to run
    end if;

    select string_agg(format('%I = r.%I', k, k), ', ' order by k) into v_set
      from unnest(v_writable) as k;

    execute format(
      'update public.jobs j set %s '
      'from jsonb_populate_record(null::public.jobs, $1::jsonb) r '
      'where j.id = $2 and j.last_seen_at < $3 '
      'returning j.id',
      v_set
    ) into v_applied using v_row, v_id, v_seen;

    if v_applied is not null then
      job_id := v_applied;
      return next;
    end if;
  end loop;
end;
$function$

REVOKE EXECUTE ON FUNCTION public.jobs_apply_updates(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_apply_updates(jsonb) TO service_role;
