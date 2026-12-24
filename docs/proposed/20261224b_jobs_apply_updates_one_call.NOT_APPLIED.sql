-- One call per source: the guarded update, the stored body and the re-derived scoring_inputs in a single round trip.
--
-- WHY. A source costs 3,658 ms in the write phase at the p50 and 6,842 ms at the p90 (24 Dec, 808 sources, run
-- 51424682600). The hops are: readStoredBodies (1), jobs_apply_updates (1 per chunk), the job_descriptions upsert
-- (1 per chunk), the scoring_inputs re-derive (1 PER ROW) and record_job_boards_seen (1 per board). At the ~600-700 ms
-- a hop costs on this instance that is 5-6 hops per source, and the per-row one is the only hop that scales with rows.
--
-- WHAT MOVES. The description write and the re-derive move into the function that already writes the rows. The
-- readStoredBodies read stays in JS, because it carries the "stored bodies only grow" rule, which is an incident rule
-- and belongs where it has cells around it. The caller's insert-path dedupe read stays too.
--
-- WHAT DOES NOT CHANGE, on purpose:
--   * the guard. `and j.last_seen_at < i.seen_at` is byte-identical to the live function's, and it decides the same
--     rows. Nothing in this file changes what the guard compares or when it fires.
--   * the return shape. Still one row per applied job id, because the caller reads `job_id` off each returned row to
--     know which rows landed and which lost the race.
--   * the re-derive is still NOT conditional on the guard, exactly as it is not conditional today: it is a separate
--     statement in the same call rather than a second request. It runs only for rows the guard let through, which is
--     the set the caller would have pushed it for.
--
-- DEFENCE IN DEPTH ON THE BODY (24 Dec). The caller already decides which bodies grow. This function refuses to
-- shrink one anyway: `on conflict ... where length(excluded.description_text) > length(coalesce(stored,''))`. A bug in
-- the caller can therefore cost a missed update, never a good body replaced by a stub - which is the failure that
-- cost 873 rows their bodies on 16 Dec.
--
-- NOT APPLIED. Owner SQL, one statement at a time. The live function's prosrc must be diffed against this file before
-- it is applied: this text is written from docs/proposed/20261215_jobs_batch_update_with_guard.NOT_APPLIED.sql plus
-- the live return shape, and a body that has drifted must win over this file.
--
-- ROLLBACK: the previous definition, kept in docs/proposed/20261223b_jobs_apply_updates_rollback.sql.

create or replace function public.jobs_apply_updates(p_updates jsonb)
returns table (job_id uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_applied uuid[];
begin
  -- 1. The guarded update, the stored body and the sections in one statement. Two data-modifying CTEs over two
  --    different tables: `updated` writes public.jobs, `descs` writes public.job_descriptions and joins the rows that
  --    actually applied, so a row that lost the race writes no body either - which is what the caller does today by
  --    pushing the description only from the applied branch.
  with incoming as (
    select *
    from jsonb_to_recordset(p_updates) as u(
      id uuid,
      seen_at timestamptz,
      title text,
      location text,
      remote_scope text,
      remote_eligibility text,
      job_type text,
      salary_text text,
      salary_min numeric,
      salary_max numeric,
      currency text,
      salary_period text,
      salary_annual_min numeric,
      salary_annual_max numeric,
      category text,
      category_source text,
      category_model_version text,
      country_code text,
      seniority text,
      skills text[],
      posted_at timestamptz,
      expires_at timestamptz,
      apply_url text,
      source_url text,
      verified boolean,
      company_id uuid,
      -- new on 24 Dec: the body and the value derived from it, carried with the row instead of fetched by a second call
      description_text text,
      description_sections jsonb,
      description_sections_version text
    )
  ),
  updated as (
    update public.jobs j
       set title              = coalesce(i.title, j.title),
           location           = coalesce(i.location, j.location),
           remote_scope       = coalesce(i.remote_scope, j.remote_scope),
           remote_eligibility = coalesce(i.remote_eligibility, j.remote_eligibility),
           job_type           = coalesce(i.job_type, j.job_type),
           salary_text        = coalesce(i.salary_text, j.salary_text),
           salary_min         = coalesce(i.salary_min, j.salary_min),
           salary_max         = coalesce(i.salary_max, j.salary_max),
           currency           = coalesce(i.currency, j.currency),
           salary_period      = coalesce(i.salary_period, j.salary_period),
           salary_annual_min  = coalesce(i.salary_annual_min, j.salary_annual_min),
           salary_annual_max  = coalesce(i.salary_annual_max, j.salary_annual_max),
           category           = coalesce(i.category, j.category),
           category_source    = coalesce(i.category_source, j.category_source),
           category_model_version = coalesce(i.category_model_version, j.category_model_version),
           country_code       = coalesce(i.country_code, j.country_code),
           seniority          = coalesce(i.seniority, j.seniority),
           skills             = coalesce(i.skills, j.skills),
           posted_at          = coalesce(i.posted_at, j.posted_at),
           expires_at         = coalesce(i.expires_at, j.expires_at),
           apply_url          = coalesce(i.apply_url, j.apply_url),
           source_url         = coalesce(i.source_url, j.source_url),
           verified           = coalesce(i.verified, j.verified),
           company_id         = coalesce(i.company_id, j.company_id),
           last_seen_at       = i.seen_at,
           is_active          = true,
           status             = 'active'
      from incoming i
     where j.id = i.id
       -- THE GUARD, unchanged: only a row this run's stamp is newer than.
       and j.last_seen_at < i.seen_at
    returning j.id
  ),
  descs as (
    insert into public.job_descriptions (job_id, description_text, updated_at, sections, sections_version)
    select i.id, i.description_text, now(), i.description_sections, i.description_sections_version
      from incoming i
      join updated u on u.id = i.id
     where i.description_text is not null
       and length(btrim(i.description_text)) > 0
    on conflict (job_id) do update
       set description_text = excluded.description_text,
           updated_at       = excluded.updated_at,
           sections         = coalesce(excluded.sections, public.job_descriptions.sections),
           sections_version = coalesce(excluded.sections_version, public.job_descriptions.sections_version)
     -- never shrink a stored body, whatever the caller decided
     where length(excluded.description_text) > length(coalesce(public.job_descriptions.description_text, ''))
    returning 1
  )
  select coalesce(array_agg(u.id), '{}'::uuid[]) into v_applied from updated u;

  -- 2. The re-derive, as its own statement in the same call: it is not conditional on the guard today either, and a
  --    single statement that updated public.jobs twice would leave which write wins undefined. Restricted to the rows
  --    the guard applied, which is the set the caller used to push it for.
  update public.jobs j
     set scoring_inputs = i.scoring_inputs
    from jsonb_to_recordset(p_updates) as i(id uuid, scoring_inputs jsonb)
   where j.id = i.id
     and i.scoring_inputs is not null
     and j.id = any(v_applied);

  return query select unnest(v_applied) as job_id;
end;
$$;

-- Read-only, before applying: does the live function already carry these columns? Run it and read the result rather
-- than assuming this file is the whole truth.
--   select pg_get_functiondef('public.jobs_apply_updates(jsonb)'::regprocedure);
-- Read-only, after a staged fire: the rows that carried a body and the rows that were re-derived, against what the
-- caller thinks it wrote.
--   select count(*) filter (where description_text is not null) as with_body from job_descriptions
--    where updated_at > now() - interval '3 hours';
