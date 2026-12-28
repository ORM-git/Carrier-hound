-- Renumbered on 28 Dec 2026 from 20261228d: main took 20261228d for 20261228d_jobs_search_vector_location.sql while this branch was open, and two
-- migrations cannot share a prefix. The content is unchanged; only the name moved, and the order this
-- file has to keep against its neighbours is preserved (c -> f -> g -> h).
-- Two corrections to promote_extraction, both from reading what the first sweep produced:
--
-- 1. summary is NOT promoted into jobs.description. The promoted descriptions were faithful (95% and 85% of their
--    content words appear in the posting) but they are paraphrases, and jobs.description should hold the posting's own
--    text. A board that shows a candidate generated prose where the employer's description belongs misrepresents the
--    posting. summary stays in job_enrichment.output, where it is clearly a derived artefact.
--
-- 2. a keyword term is promoted only when the posting states it. 19 of 115 promoted terms were the model's
--    abstractions - "Team Leadership", "Stakeholder Alignment" - grounded by a quote about leading a team rather than
--    stated as a term. A scorer matching exact keys cannot use those, so they are dropped and recorded, not written.
--    An alias table lets a term match through a form the posting actually uses (k8s for Kubernetes).

create table if not exists public.skill_term_alias (
  term text not null,
  alias text not null,
  primary key (term, alias)
);

insert into public.skill_term_alias (term, alias) values
  ('kubernetes', 'k8s'), ('kubernetes', 'kube'),
  ('postgresql', 'postgres'), ('postgresql', 'psql'),
  ('javascript', 'js'), ('javascript', 'ecmascript'),
  ('typescript', 'ts'),
  ('node.js', 'nodejs'), ('node.js', 'node js'),
  ('machine learning', 'ml'),
  ('google cloud', 'gcp'), ('google cloud', 'google cloud platform'),
  ('amazon web services', 'aws'),
  ('continuous integration', 'ci/cd'), ('continuous integration', 'cicd'),
  ('rest api', 'rest'), ('rest api', 'restful'),
  ('power bi', 'powerbi'),
  ('github actions', 'gh actions'),
  ('microsoft azure', 'azure'),
  ('relational database', 'sql')
on conflict do nothing;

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
  kws text[];
  kept text[];
  dropped text[];
  band text;
  lvl text;
  et text;
  jt text;
  sal jsonb;
  yrs jsonb;
  body_norm text;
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

  -- The posting's own text, normalised once: lowercased with everything but letters and digits removed, so that
  -- "Data Science", "data-science" and "DataScience" compare equal and an alias can be matched the same way.
  select regexp_replace(lower(coalesce(d.description_text, j.description, '')), '[^a-z0-9]', '', 'g')
    into body_norm
    from (select 1) one
    left join public.job_descriptions d on d.job_id = p_job_id;

  -- skills <- keywords[].term, kept only when the posting states the term (or one of its aliases)
  select array_agg(distinct btrim(x->>'term')) into kws
  from jsonb_array_elements(coalesce(e.output->'keywords', '[]'::jsonb)) x
  where coalesce(btrim(x->>'term'), '') <> '';

  if kws is not null and array_length(kws, 1) > 0 then
    select array_agg(t), array_agg(t) filter (where not grounded) into kept, dropped
    from (
      select t, exists (
        select 1 from public.skill_term_alias a
        where lower(a.term) = lower(t)
          and position(regexp_replace(lower(a.alias), '[^a-z0-9]', '', 'g') in coalesce(body_norm, '')) > 0
      ) or position(regexp_replace(lower(t), '[^a-z0-9]', '', 'g') in coalesce(body_norm, '')) > 0 as grounded
      from unnest(kws) as t
    ) s;

    if dropped is not null then
      insert into public.job_field_provenance (job_id, column_name, outcome, reason, value_text, job_field_group, model, prompt_version, body_hash)
      select p_job_id, 'skills', 'refused', 'term not stated in the posting', t, p_field_group, e.model, e.prompt_version, e.body_hash
      from unnest(dropped) as t;
      v_r := v_r + coalesce(array_length(dropped, 1), 0);
    end if;

    if kept is not null and array_length(kept, 1) > 0 then
      if coalesce(array_length(j.skills, 1), 0) = 0 then
        update public.jobs set skills = kept, skills_source = 'extract:' || coalesce(e.prompt_version, 'unknown') where id = p_job_id;
        insert into public.job_field_provenance (job_id, column_name, outcome, value_text, job_field_group, model, prompt_version, body_hash)
        values (p_job_id, 'skills', 'promoted', array_to_string(kept, ', '), p_field_group, e.model, e.prompt_version, e.body_hash);
        v_p := v_p + 1;
      else
        insert into public.job_field_provenance (job_id, column_name, outcome, reason, job_field_group, model, prompt_version, body_hash)
        values (p_job_id, 'skills', 'conflict', 'target not empty', p_field_group, e.model, e.prompt_version, e.body_hash);
        v_c := v_c + 1;
      end if;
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

  -- seniority_level <- facts.seniority_band.value. Lossy by design: three bands have no canonical equivalent and are
  -- refused rather than approximated, with the band kept so a better mapping can be re-derived.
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

  -- salary <- facts.salary.value. jobs.salary_period allows only yearly, monthly and hourly; a daily rate is refused
  -- rather than stored under a period that would misstate it by a factor of about 250.
  sal := e.output->'facts'->'salary'->'value';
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

alter table public.skill_term_alias enable row level security;
revoke all on table public.skill_term_alias from anon, authenticated;
grant select on table public.skill_term_alias to service_role;

-- File-local, because a guard reads each migration on its own: this file replaces the function, so it also closes it
-- again. Revoke from the roles as well as from PUBLIC - PUBLIC is not a superset of the explicit grants.
revoke execute on function public.promote_extraction(uuid, text) from public;
revoke execute on function public.promote_extraction(uuid, text) from anon, authenticated;
grant execute on function public.promote_extraction(uuid, text) to service_role;

-- ROLLBACK (run manually, in order)
--   -- the function reverts to the 20261228c version: re-apply 20261228c_promote_extraction.sql
--   drop table if exists public.skill_term_alias;
--   NOTE: the revert restores summary -> description promotion, which this file removed on purpose; that is the
--   previous state, not a fix.
