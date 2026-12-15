-- One statement for a fire's job updates, with the last_seen_at race guard kept in the WHERE clause.
--
-- WHY. The 02:18:45Z fire on 15 Dec wrote 23,406 updated rows, one UPDATE statement per row, five at a time
-- (scripts/ingest.ts, updateExistingJobs). Each statement is a round trip; the fire spent roughly 1,400s of its
-- 6,024s on them, which is database load as well as wall time. Batching turns 23,406 statements into ~118 (200 rows
-- per call, the same INGEST_DB_CHUNK the rest of the ingest uses) and leaves the guard exactly as it is.
--
-- THE GUARD. The per-row update is conditional: `.lt('last_seen_at', seenAt)`. Two overlapping runs can both read
-- the same row as changed, and without the condition the later write overwrites the earlier one's fresher row with
-- older content, producing a row that holds fields from both fetches. A plain multi-row upsert cannot express that
-- condition, which is why this is a function and not an upsert: the WHERE clause applies per row inside one
-- statement.
--
-- NOT APPLIED. Owner SQL, his order, one statement at a time. Nothing calls this function until the ingest is
-- changed to use it, so applying it changes no behaviour on its own.
--
-- BEFORE / AFTER, measured on the 02:18:45Z fire (804 boards, 6,024s):
--   UPDATE statements for existing rows: 23,406  ->  118 (200 rows per call)
--   wall time in updateExistingJobs:     ~1,400s ->  ~250-400s (estimate: one round trip per 200 rows plus the
--                                                     server-side work the database was already doing)
--   rows written:                        23,406  ->  23,406 (unchanged; a row whose stored last_seen_at is not
--                                                     older than the run's stamp is still skipped and counted)

create or replace function public.jobs_apply_updates(p_updates jsonb)
returns table (applied int, skipped int)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_applied int;
begin
  with incoming as (
    select *
    from jsonb_to_recordset(p_updates) as u(
      id uuid,
      seen_at timestamptz,
      -- every column the update payload can carry; a null means "leave as stored"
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
      company_id uuid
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
    returning 1
  )
  select count(*) into v_applied from updated;

  return query select v_applied, (jsonb_array_length(p_updates) - v_applied);
end;
$$;

-- Rollback is dropping the function; the ingest does not call it yet.
-- drop function if exists public.jobs_apply_updates(jsonb);

-- Read-only check before anything is applied: how many rows the current fire would have batched.
-- select count(*) from jobs where is_active and last_seen_at > now() - interval '2 hours';
