-- One call per source: the guarded update, the stored body and the re-derived scoring_inputs in a single round trip.
--
-- WHY. A source costs 3,658 ms in the write phase at the p50 and 6,842 ms at the p90 (24 Dec, 808 sources, run
-- 51424682600). The hops are: readStoredBodies (1), jobs_apply_updates (1 per chunk), the job_descriptions upsert
-- (1 per chunk), the scoring_inputs re-derive (1 PER ROW) and record_job_boards_seen (1 per board). At the ~600-700 ms
-- a hop costs on this instance that is 5-6 hops per source, and the per-row one is the only hop that scales with rows.
--
-- WHAT MOVES. The description write and the re-derive move into the function that already writes the rows, and the
-- function stops running one statement per row. The readStoredBodies read stays in JS, because it carries the
-- "stored bodies only grow" rule, which is an incident rule and belongs where it has cells around it. The caller's
-- insert-path dedupe read stays too.
--
-- THIS IS A RE-CUT OF THE 24 DEC DRAFT, after a review against the deployed body. The draft had two defects, both of
-- them silent:
--   1. it declared `seen_at` while the caller sends `last_seen_at`. jsonb_to_recordset ignores a key with no column,
--      so the stamp would have been NULL on every row, `j.last_seen_at < NULL` is NULL, and NOT ONE ROW would have
--      applied - with the caller counting every row as a lost race and `written` still looking plausible.
--   2. it replaced the key-driven SET list with a fixed 27 columns. The deployed function builds the SET list from
--      each row's own keys, so a fixed list silently stops writing every writable column it omits. Thirteen of them
--      are in today's payload (source, source_job_id, company, remote, description, country, is_remote,
--      role_category, top_keywords, dedupe_hash, source_type, source_priority, verified_at). A fixed list cannot be
--      completed by hand either: it has to match a schema that is not in this repository, so it would drift again.
--
-- So the key-driven SET list and the loud raise are KEPT, exactly as deployed, and the speed comes from a different
-- place: rows are grouped by their own key set, and each group is written by ONE set-based statement instead of one
-- statement per row. A 25-row chunk with one key shape is one UPDATE; the deployed body runs 25.
--
-- WHAT IS PRESERVED, and how it was checked (against the deployed body in
-- supabase/migrations/20261223b_jobs_apply_updates_hoist_writable_columns.sql, which is the copy of production this
-- repository holds - NOT against production's pg_get_functiondef, which this lane cannot read; the reviewer holds
-- that check):
--   * the writable-column resolution, once per call, from information_schema.columns, and the per-row intersection
--     of that row's keys with it: same query, same is_generated = 'NEVER' filter, same order.
--   * the loud raise on a key that is not a writable column of public.jobs, on a row with no id, on a row with no
--     last_seen_at, and on a payload that is not an array: same messages, same conditions. The raise is the only
--     reason a payload change and a function change cannot diverge silently, and it survives here untouched.
--   * exactly the columns a row carries are the columns written. No column is written for a key the row does not
--     have, and a key the row does have is written even when its value is null - which is what the deployed per-row
--     `set %s from jsonb_populate_record(...)` does, and what a `coalesce(i.x, j.x)` list would have broken.
--   * the race guard decides the same rows: `j.last_seen_at < r.last_seen_at`, where r is the same row's stamp the
--     deployed body passes as $3. A row that lost the race writes no content and no body.
--   * the return shape: one row per applied id, so the caller still knows which rows landed.
--
-- THE THREE KEYS THAT ARE NOT COLUMNS OF public.jobs (description_text, description_sections,
-- description_sections_version) and scoring_inputs, which is a column but is written by its own statement: all four
-- are stripped from the key set before the SET list is built, and all four are allowed by the validation. Every other
-- unknown key still raises.
--
-- DEFENCE IN DEPTH ON THE BODY (24 Dec). The caller already decides which bodies grow. This function refuses to
-- shrink one anyway: `on conflict ... where length(excluded.description_text) > length(coalesce(stored,''))`. A bug in
-- the caller can therefore cost a missed update, never a good body replaced by a stub - which is the failure that
-- cost 873 rows their bodies on 16 Dec.
--
-- THE RE-DERIVE. `scoring_inputs` is skipped when the payload does not carry it, so an old caller leaves the stored
-- value alone instead of writing NULL over it, and it is written only for rows the guard applied. It stays a second
-- statement because a single statement cannot update public.jobs twice with a defined winner.
--
-- NOT APPLIED. Owner SQL, one statement at a time, and the live prosrc must be diffed against this file first.
-- ROLLBACK: the previous definition, in supabase/migrations/20261223b_jobs_apply_updates_hoist_writable_columns.sql.

create or replace function public.jobs_apply_updates(p_updates jsonb)
returns table (job_id uuid)
language plpgsql
security definer
set search_path = public
as $$
-- The OUT column is named job_id because the caller reads `row.job_id` off every returned row, and that name is also
-- a column in job_descriptions: without this, `on conflict (job_id)` is ambiguous inside the body. use_column resolves
-- every ambiguous reference to the column, which is what every reference in this body means.
#variable_conflict use_column
declare
  -- Keys the payload carries that are not columns of public.jobs, plus the one column written by its own statement.
  -- Stripped from the SET list, allowed by the validation, and never written by the guarded UPDATE.
  c_extras constant text[] := array['description_text', 'description_sections', 'description_sections_version', 'scoring_inputs'];
  v_row      jsonb;
  v_id       uuid;
  v_seen     timestamptz;
  v_keys     text[];
  v_all_keys text[];
  v_ok_keys  text[];
  v_unknown  text[];
  v_set      text;
  v_sig      text;
  v_applied  uuid;
  v_groups   jsonb := '{}'::jsonb;
  v_rows     jsonb;
  v_ids      uuid[] := '{}'::uuid[];
begin
  if p_updates is null or jsonb_typeof(p_updates) <> 'array' then
    raise exception 'jobs_apply_updates: p_updates must be a jsonb array';
  end if;

  -- Once per call, not once per row: every key any row in this payload names, minus 'id', and which of those are
  -- writable, non-generated columns of public.jobs. Unchanged from the deployed body.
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

  -- Validate every row, and group the rows by the exact key set they carry. Two rows in one group carry the same
  -- keys, so one statement can write both without writing a column either of them omitted.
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
     where k <> 'id'
       and not (k = any (c_extras));

    select array_agg(k order by k) into v_unknown
      from jsonb_object_keys(v_row) as k
     where k <> 'id'
       and not (k = any (c_extras))
       and not (k = any (coalesce(v_ok_keys, '{}'::text[])));

    if v_unknown is not null then
      raise exception 'jobs_apply_updates: row % names column(s) that are not writable on public.jobs: %',
        v_id, array_to_string(v_unknown, ', ');
    end if;

    if v_keys is null or array_length(v_keys, 1) is null then
      continue;  -- nothing but the id, and the extras: no row write to run
    end if;

    v_sig := array_to_string(v_keys, ',');
    v_groups := jsonb_set(v_groups, array[v_sig],
      coalesce(v_groups -> v_sig, '[]'::jsonb) || jsonb_build_array(v_row));
  end loop;

  -- One guarded UPDATE per distinct key set. The SET list is built from that group's own keys, so the columns written
  -- are exactly the columns the rows carry - and jsonb_populate_recordset leaves every other column untouched because
  -- the statement never names it.
  for v_sig, v_rows in select key, value from jsonb_each(v_groups)
  loop
    select string_agg(format('%I = r.%I', k, k), ', ' order by k) into v_set
      from unnest(string_to_array(v_sig, ',')) as k;

    for v_applied in execute format(
      'update public.jobs j set %s '
      'from jsonb_populate_recordset(null::public.jobs, $1) r '
      'where j.id = r.id and j.last_seen_at < r.last_seen_at '
      'returning j.id',
      v_set
    ) using v_rows
    loop
      v_ids := v_ids || v_applied;
      job_id := v_applied;
      return next;
    end loop;
  end loop;

  -- The body, for the rows that applied and only those, with the shrink fence inside the statement as well as in the
  -- caller. jsonb_to_recordset rather than populate_record because three of these keys are not columns of public.jobs.
  insert into public.job_descriptions (job_id, description_text, updated_at, sections, sections_version)
  select i.id, i.description_text, now(), i.description_sections, i.description_sections_version
    from jsonb_to_recordset(p_updates) as i(
           id uuid, description_text text, description_sections jsonb, description_sections_version text)
   where i.description_text is not null
     and length(btrim(i.description_text)) > 0
     and i.id = any (v_ids)
  on conflict (job_id) do update
     set description_text = excluded.description_text,
         updated_at       = excluded.updated_at,
         sections         = coalesce(excluded.sections, public.job_descriptions.sections),
         sections_version = coalesce(excluded.sections_version, public.job_descriptions.sections_version)
   where length(excluded.description_text) > length(coalesce(public.job_descriptions.description_text, ''));

  -- The re-derive, as its own statement: it is not conditional on the guard today either, and a single statement that
  -- updated public.jobs twice would leave which write wins undefined. An absent value writes nothing.
  update public.jobs j
     set scoring_inputs = i.scoring_inputs
    from jsonb_to_recordset(p_updates) as i(id uuid, scoring_inputs jsonb)
   where j.id = i.id
     and i.scoring_inputs is not null
     and j.id = any (v_ids);
end;
$$;

REVOKE ALL ON FUNCTION public.jobs_apply_updates(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_apply_updates(jsonb) TO service_role;

-- Read-only, before applying: the deployed body this file was written against. Run it and read it rather than
-- trusting the comment above.
--   select pg_get_functiondef('public.jobs_apply_updates(jsonb)'::regprocedure);
-- Read-only, after a staged fire: rows that carried a body, against what the caller thinks it wrote.
--   select count(*) filter (where description_text is not null) as with_body from job_descriptions
--    where updated_at > now() - interval '3 hours';
