-- Promotion: the extraction worker writes job_enrichment; nothing has ever moved those accepted fields into the
-- columns a reader is served. This adds the provenance table and the one function that moves them, so a promoted
-- value can be traced to the model call and the date that produced it, and reverted by query.
--
-- Rules, in order:
--   * promote only into an EMPTY target. A column that already holds a value is the product's current truth; a model
--     value is a candidate. A conflict is recorded and nothing is written.
--   * a lossy mapping is refused rather than approximated: seniority bands with no canonical equivalent (associate,
--     manager, executive) are recorded as refused, because a wrong seniority is a wrong score.
--   * idempotent on (job_id, field_group): a group that has already promoted never promotes twice.

create table if not exists public.job_field_provenance (
  id bigserial primary key,
  job_id uuid not null references public.jobs(id) on delete cascade,
  column_name text not null,
  outcome text not null check (outcome in ('promoted', 'conflict', 'refused')),
  reason text,
  value_text text,
  source_value text,
  job_field_group text,
  model text,
  prompt_version text,
  body_hash text,
  promoted_at timestamptz not null default now()
);
create index if not exists job_field_provenance_job_idx on public.job_field_provenance (job_id, column_name);
create index if not exists job_field_provenance_group_idx on public.job_field_provenance (job_id, job_field_group, outcome);

create or replace function public.promote_extraction(p_job_id uuid, p_field_group text)
returns table (promoted int, conflicted int, refused int)
language plpgsql
as $fn$
declare
  e record;
  j record;
  v_p int := 0;
  v_c int := 0;
  v_r int := 0;
  summary text;
  kws text[];
  band text;
  lvl text;
  et text;
  jt text;
  sal jsonb;
  yrs jsonb;
begin
  select * into e from public.job_enrichment where job_id = p_job_id and field_group = p_field_group;
  if not found or e.status <> 'ok' or e.output is null then
    return query select 0, 0, 0;
    return;
  end if;
  if exists (select 1 from public.job_field_provenance p
              where p.job_id = p_job_id and p.job_field_group = p_field_group and p.outcome = 'promoted') then
    return query select 0, 0, 0;
    return;
  end if;
  select * into j from public.jobs where id = p_job_id;
  if not found then
    return query select 0, 0, 0;
    return;
  end if;

  -- description <- summary
  summary := nullif(btrim(coalesce(e.output->>'summary', '')), '');
  if summary is not null then
    if coalesce(btrim(j.description), '') = '' then
      update public.jobs set description = summary where id = p_job_id;
      insert into public.job_field_provenance (job_id, column_name, outcome, value_text, job_field_group, model, prompt_version, body_hash)
      values (p_job_id, 'description', 'promoted', left(summary, 200), p_field_group, e.model, e.prompt_version, e.body_hash);
      v_p := v_p + 1;
    else
      insert into public.job_field_provenance (job_id, column_name, outcome, reason, job_field_group, model, prompt_version, body_hash)
      values (p_job_id, 'description', 'conflict', 'target not empty', p_field_group, e.model, e.prompt_version, e.body_hash);
      v_c := v_c + 1;
    end if;
  end if;

  -- skills <- keywords[].term
  select array_agg(distinct btrim(x->>'term')) into kws
  from jsonb_array_elements(coalesce(e.output->'keywords', '[]'::jsonb)) x
  where coalesce(btrim(x->>'term'), '') <> '';
  if kws is not null and array_length(kws, 1) > 0 then
    if coalesce(array_length(j.skills, 1), 0) = 0 then
      update public.jobs set skills = kws, skills_source = 'extract:' || coalesce(e.prompt_version, 'unknown') where id = p_job_id;
      insert into public.job_field_provenance (job_id, column_name, outcome, value_text, job_field_group, model, prompt_version, body_hash)
      values (p_job_id, 'skills', 'promoted', array_to_string(kws, ', '), p_field_group, e.model, e.prompt_version, e.body_hash);
      v_p := v_p + 1;
    else
      insert into public.job_field_provenance (job_id, column_name, outcome, reason, job_field_group, model, prompt_version, body_hash)
      values (p_job_id, 'skills', 'conflict', 'target not empty', p_field_group, e.model, e.prompt_version, e.body_hash);
      v_c := v_c + 1;
    end if;
  end if;

  -- job_type <- facts.employment_type.value, only where the stored value is absent or the unstated sentinel 'job'
  et := e.output->'facts'->'employment_type'->>'value';
  if et is not null then
    jt := case et
            when 'full_time' then 'full-time'
            when 'part_time' then 'part-time'
            when 'contract' then 'contract'
            when 'internship' then 'internship'
            when 'temporary' then 'other'
            when 'volunteer' then 'other'
            when 'other' then 'other'
            else null end;
    if jt is null then
      insert into public.job_field_provenance (job_id, column_name, outcome, reason, source_value, job_field_group, model, prompt_version, body_hash)
      values (p_job_id, 'job_type', 'refused', 'no canonical value for employment_type', et, p_field_group, e.model, e.prompt_version, e.body_hash);
      v_r := v_r + 1;
    elsif j.job_type is null or j.job_type = 'job' then
      update public.jobs set job_type = jt where id = p_job_id;
      insert into public.job_field_provenance (job_id, column_name, outcome, value_text, source_value, job_field_group, model, prompt_version, body_hash)
      values (p_job_id, 'job_type', 'promoted', jt, et, p_field_group, e.model, e.prompt_version, e.body_hash);
      v_p := v_p + 1;
    else
      insert into public.job_field_provenance (job_id, column_name, outcome, reason, source_value, job_field_group, model, prompt_version, body_hash)
      values (p_job_id, 'job_type', 'conflict', 'target not empty', et, p_field_group, e.model, e.prompt_version, e.body_hash);
      v_c := v_c + 1;
    end if;
  end if;

  -- seniority_level <- facts.seniority_band.value. The mapping is lossy by design: three bands have no canonical
  -- equivalent and are refused rather than approximated, with the band kept so a better mapping can be re-derived.
  band := e.output->'facts'->'seniority_band'->>'value';
  if band is not null then
    lvl := case band
             when 'intern' then 'intern'
             when 'entry' then 'entry'
             when 'mid' then 'mid'
             when 'senior' then 'senior'
             when 'lead' then 'lead'
             when 'director' then 'director'
             else null end;
    if lvl is null then
      insert into public.job_field_provenance (job_id, column_name, outcome, reason, source_value, job_field_group, model, prompt_version, body_hash)
      values (p_job_id, 'seniority_level', 'refused', 'band has no canonical equivalent', band, p_field_group, e.model, e.prompt_version, e.body_hash);
      v_r := v_r + 1;
    elsif j.seniority_level is null then
      update public.jobs set seniority_level = lvl where id = p_job_id;
      insert into public.job_field_provenance (job_id, column_name, outcome, value_text, source_value, job_field_group, model, prompt_version, body_hash)
      values (p_job_id, 'seniority_level', 'promoted', lvl, band, p_field_group, e.model, e.prompt_version, e.body_hash);
      v_p := v_p + 1;
    else
      insert into public.job_field_provenance (job_id, column_name, outcome, reason, source_value, job_field_group, model, prompt_version, body_hash)
      values (p_job_id, 'seniority_level', 'conflict', 'target not empty', band, p_field_group, e.model, e.prompt_version, e.body_hash);
      v_c := v_c + 1;
    end if;
  end if;

  -- salary <- facts.salary.value, only when all four parts are present and the target is wholly empty
  sal := e.output->'facts'->'salary'->'value';
  -- jobs.salary_period allows only yearly, monthly and hourly (jobs_salary_period_check). The contract says
  -- year, month, day, hour. 'day' has no equivalent here, so a daily rate is refused rather than stored under a
  -- period that would misstate it by a factor of about 250.
  if sal is not null and (sal ? 'min') and (sal ? 'max') and (sal ? 'currency') and (sal ? 'period')
     and (sal->>'period') in ('year', 'month', 'hour') then
    if j.salary_min is null and j.salary_max is null then
      update public.jobs
         set salary_min = (sal->>'min')::numeric,
             salary_max = (sal->>'max')::numeric,
             currency = sal->>'currency',
             salary_period = case sal->>'period' when 'year' then 'yearly' when 'month' then 'monthly' else 'hourly' end
       where id = p_job_id;
      insert into public.job_field_provenance (job_id, column_name, outcome, value_text, job_field_group, model, prompt_version, body_hash)
      values (p_job_id, 'salary', 'promoted', sal::text, p_field_group, e.model, e.prompt_version, e.body_hash);
      v_p := v_p + 1;
    else
      insert into public.job_field_provenance (job_id, column_name, outcome, reason, job_field_group, model, prompt_version, body_hash)
      values (p_job_id, 'salary', 'conflict', 'target not empty', p_field_group, e.model, e.prompt_version, e.body_hash);
      v_c := v_c + 1;
    end if;
  end if;

  -- experience_years <- facts.years_experience.value
  yrs := e.output->'facts'->'years_experience'->'value';
  if yrs is not null and (yrs ? 'min' or yrs ? 'max') then
    if j.experience_years_min is null and j.experience_years_max is null then
      update public.jobs
         set experience_years_min = nullif(yrs->>'min', '')::numeric,
             experience_years_max = nullif(yrs->>'max', '')::numeric,
             experience_years_source = 'extract:' || coalesce(e.prompt_version, 'unknown')
       where id = p_job_id;
      insert into public.job_field_provenance (job_id, column_name, outcome, value_text, job_field_group, model, prompt_version, body_hash)
      values (p_job_id, 'experience_years', 'promoted', yrs::text, p_field_group, e.model, e.prompt_version, e.body_hash);
      v_p := v_p + 1;
    else
      insert into public.job_field_provenance (job_id, column_name, outcome, reason, job_field_group, model, prompt_version, body_hash)
      values (p_job_id, 'experience_years', 'conflict', 'target not empty', p_field_group, e.model, e.prompt_version, e.body_hash);
      v_c := v_c + 1;
    end if;
  end if;

  return query select v_p, v_c, v_r;
end;
$fn$;

-- jobs.experience_years_source exists in production but in no migration in this tree, so a chain-built database fails
-- on the update below. Created here if absent rather than having the function stop writing provenance it can use.
alter table public.jobs add column if not exists experience_years_source text;

-- A new table in public is readable and writable by anon and authenticated by default, and a new function is
-- executable by PUBLIC. Both are closed here in the same migration that creates them.
alter table public.job_field_provenance enable row level security;
revoke all on table public.job_field_provenance from anon, authenticated;
grant select, insert, update, delete on table public.job_field_provenance to service_role;
revoke all on sequence public.job_field_provenance_id_seq from anon, authenticated;
grant usage, select on sequence public.job_field_provenance_id_seq to service_role;
revoke execute on function public.promote_extraction(uuid, text) from public;
revoke execute on function public.promote_extraction(uuid, text) from anon, authenticated;
grant execute on function public.promote_extraction(uuid, text) to service_role;

-- ROLLBACK (run manually, in order; the function first, then the table)
--   drop function if exists public.promote_extraction(uuid, text);
--   drop table if exists public.job_field_provenance;
--   NOTE: public.jobs.experience_years_source pre-dates this migration in production, so it is left in place here -
--   dropping it would delete a column this file did not create. The `add column if not exists` is a no-op there.
