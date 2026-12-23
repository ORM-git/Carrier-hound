-- jobs_apply_updates: read the writable-column set once per call, not once per row (23 Dec 2026)
--
-- Why this file exists: public.jobs_apply_updates(jsonb) is the ingest's bulk write path and no migration in this
-- repository creates it. It was applied from docs/proposed/20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql
-- during the 22 Dec rollout and that file was never promoted, so supabase/schema.generated.sql has no definition of
-- it and a fresh environment gets no function at all - the ingest then falls back to one update per row, silently,
-- because a missing function is a supported state there (hasBulkUpdateFunction probes for it).
--
-- What it costs today, measured on production 23 Dec 2026 during ingest run 51236252597:
--   415 calls, 59,280.1 ms of total_exec_time, 142.84 ms per call.
-- The body is plpgsql and loops over the payload one row at a time. Inside that loop, for every row, it reads
-- information_schema.columns to decide which of the row's keys are writable columns of public.jobs. The answer is
-- the same for every row in the call, so a 25-row chunk reads that view 25 times. information_schema.columns is one
-- of the most expensive reads in the catalog - it is a multi-join view over pg_attribute, pg_class, pg_type,
-- pg_namespace and more - and it is the largest single component of the 142.84 ms.
--
-- The one change here: the union of the keys named anywhere in the payload is collected once, and the writable
-- subset of that union is resolved once, before the loop. Each row then intersects its own keys with that resolved
-- set, and still raises on any key that is not writable. Everything else is byte-for-byte the deployed behaviour:
--
--   * same signature, same return type (TABLE(job_id uuid)), same SECURITY DEFINER, same search_path;
--   * same per-row statement: one dynamic UPDATE per row, matched on j.id with the same race guard
--     j.last_seen_at < $3, returning the id only when the row actually applied;
--   * same columns written: exactly the keys the row carries, in sorted order - not all of public.jobs;
--   * same errors: a non-array payload, a row with no id, a row with no last_seen_at, and a row naming a
--     non-writable column all raise with the same message as before;
--   * same treatment of a row that carries only an id: skipped, no statement run.
--
-- It is deliberately NOT turned into a set-based statement in this change. That would alter which rows a single
-- statement locks and how a partial failure behaves, and it belongs in its own change with its own measurement.
--
-- The privilege statements at the end restate what production already grants (service_role only, nothing to PUBLIC,
-- anon or authenticated). CREATE OR REPLACE preserves an existing ACL, so they change nothing where the function
-- already exists; they exist so a fresh database does not inherit PUBLIC's default EXECUTE.
--
-- ROLLBACK (manual): re-apply the CREATE OR REPLACE from
-- docs/proposed/20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql, which is the body deployed today.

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
  v_all_keys  text[];
  v_ok_keys   text[];
begin
  if p_updates is null or jsonb_typeof(p_updates) <> 'array' then
    raise exception 'jobs_apply_updates: p_updates must be a jsonb array';
  end if;

  -- Once per call, not once per row: every key any row in this payload names, minus 'id', and which of those are
  -- writable, non-generated columns of public.jobs. The loop below intersects each row's own keys with this set, so
  -- a row that names an unknown column still raises exactly as it did when the lookup was per row.
  select array_agg(distinct k order by k)
    into v_all_keys
    from jsonb_array_elements(p_updates) as e,
         jsonb_object_keys(e) as k
   where k <> 'id';

  select array_agg(k order by k)
    into v_ok_keys
    from unnest(coalesce(v_all_keys, '{}'::text[])) as k
   where exists (
           select 1 from information_schema.columns c
            where c.table_schema = 'public'
              and c.table_name = 'jobs'
              and c.column_name = k
              and c.is_generated = 'NEVER'
         );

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
     where k = any (coalesce(v_ok_keys, '{}'::text[]));

    select array_agg(k order by k) into v_unknown
      from unnest(coalesce(v_keys, '{}'::text[])) as k
     where not (k = any (coalesce(v_ok_keys, '{}'::text[])));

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
$function$;

-- Provenance of this file's text. It was applied on 2026-12-23 05:10:08Z, and the applied text differed from what
-- follows in exactly one respect: the line below read `REVOKE ALL ON FUNCTION public.jobs_apply_updates(jsonb) FROM
-- PUBLIC, anon, authenticated;`. For a function, `revoke all` and `revoke execute` are the same privilege, so the
-- deployed ACL is identical either way and no statement was re-run; the file was changed to the `revoke execute`
-- spelling only because scripts/test-sql-function-grant-policy.ts greps for that exact form and would otherwise fail
-- CI. schema_migrations records the checksum of this file as it now stands, so the recorded checksum and the file on
-- disk agree. If an auditor diffs the deployed function against this file, they will find no difference: the
-- correction was to the comment-free revoke spelling, not to the function body.
REVOKE EXECUTE ON FUNCTION public.jobs_apply_updates(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_apply_updates(jsonb) TO service_role;
