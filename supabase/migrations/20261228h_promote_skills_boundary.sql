-- Renumbered on 28 Dec 2026 from 20261228f: main took 20261228f for 20261228f on this branch while this branch was open, and two
-- migrations cannot share a prefix. The content is unchanged; only the name moved, and the order this
-- file has to keep against its neighbours is preserved (c -> f -> g -> h).
-- Two defects found by reading the first promotion sweep, one in the skills path and one in the queue path.
--
-- 1. The grounding match in 20261228f compared against the posting with every non-alphanumeric character removed and
--    used position(), which has no term boundary, so it promoted skills the posting never stated: the alias 'js' was
--    satisfied by 'json', 'ts' by 'startups', 'sql' by 'mysql'. A wrong term on a live row is the failure 20261228f
--    exists to prevent. The match is now against the posting's tokens: the body is normalised to space-separated
--    lowercase alphanumerics and padded with a space at each end, and a term matches only as a whole token run
--    (' ' || term || ' '). 'node js' still matches 'node.js' and 'CI/CD' still matches 'ci cd'; 'js' no longer
--    matches 'json'.
--
--    Two allowances keep stated terms that a bare token match would lose, both visible in the first sweep:
--      * a term written as one word where the posting separates it - DataScience, MachineLearning, RootCause - is
--        split on its own case boundary before matching, so it compares as 'data science'.
--      * a plural on either side counts as the same term: the term is also tried with a trailing 's' and without one,
--        so 'Runbook' matches 'runbooks' and 'Partnerships' matches 'partnership'.
--    Nothing else is approximated. A term that is still not stated is refused and recorded, not written.
--
-- 2. A term that normalises to one or two characters ('R', 'Go', 'C') cannot be grounded by a token match without
--    matching ordinary prose. It is refused and recorded rather than matched on a coin flip, unless it is a curated
--    entry in skill_term_alias, where 'js' and 'ml' are stated deliberately.
--
-- 3. job_promotion_gap makes "claimed by the worker and never promoted" visible. The queue deliberately does not read
--    promotion - it follows what readers open, not what a model failed on - so the priority table and the provenance
--    table never meet on their own and a silent non-promotion had no query. This view is that query.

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
  short_terms text[];
  unstated text[];
  band text;
  lvl text;
  et text;
  jt text;
  sal jsonb;
  yrs jsonb;
  body_padded text;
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

  -- The posting's tokens, once: lowercased, every run of non-alphanumerics folded to one space, padded with a space at
  -- each end so a whole-token match is a plain position() against ' term '.
  select ' ' || btrim(regexp_replace(lower(coalesce(d.description_text, j.description, '')), '[^a-z0-9]+', ' ', 'g')) || ' '
    into body_padded
    from (select 1) one
    left join public.job_descriptions d on d.job_id = p_job_id;

  -- skills <- keywords[].term, kept only when the posting states the term or one of its aliases as whole tokens
  select array_agg(distinct btrim(x->>'term')) into kws
  from jsonb_array_elements(coalesce(e.output->'keywords', '[]'::jsonb)) x
  where coalesce(btrim(x->>'term'), '') <> '';

  if kws is not null and array_length(kws, 1) > 0 then
    select array_agg(t) filter (where verdict = 'kept'),
           array_agg(t) filter (where verdict = 'short'),
           array_agg(t) filter (where verdict = 'unstated')
      into kept, short_terms, unstated
    from (
      select t, case
               when nt = '' then 'empty'
               when length(replace(nt, ' ', '')) < 3 and not curated then 'short'
               when exists (select 1 from unnest(variants) v
                             where position(' ' || v || ' ' in coalesce(body_padded, ' ')) > 0) then 'kept'
               else 'unstated'
             end as verdict
      from (
        select t, nt, curated,
               array(select distinct v from (
                 select unnest(array[nt, nt || 's',
                                     case when nt ~ 's$' then left(nt, length(nt) - 1) else nt end]) as v
                 union all
                 select unnest(array[al.an, al.an || 's',
                                     case when al.an ~ 's$' then left(al.an, length(al.an) - 1) else al.an end])
                 from (
                   select btrim(regexp_replace(regexp_replace(a.alias, '([a-z0-9])([A-Z])', '\1 \2', 'g'), '[^a-zA-Z0-9]+', ' ', 'g')) as an
                   from public.skill_term_alias a
                   where btrim(regexp_replace(regexp_replace(a.term, '([a-z0-9])([A-Z])', '\1 \2', 'g'), '[^a-zA-Z0-9]+', ' ', 'g')) = nt
                 ) al
               ) z) as variants
        from (
          select t,
                 btrim(regexp_replace(regexp_replace(t, '([a-z0-9])([A-Z])', '\1 \2', 'g'), '[^a-zA-Z0-9]+', ' ', 'g')) as nt,
                 exists (
                   select 1 from public.skill_term_alias a
                   where btrim(regexp_replace(regexp_replace(a.term, '([a-z0-9])([A-Z])', '\1 \2', 'g'), '[^a-zA-Z0-9]+', ' ', 'g')) = btrim(regexp_replace(regexp_replace(t, '([a-z0-9])([A-Z])', '\1 \2', 'g'), '[^a-zA-Z0-9]+', ' ', 'g'))
                      or btrim(regexp_replace(regexp_replace(a.alias, '([a-z0-9])([A-Z])', '\1 \2', 'g'), '[^a-zA-Z0-9]+', ' ', 'g')) = btrim(regexp_replace(regexp_replace(t, '([a-z0-9])([A-Z])', '\1 \2', 'g'), '[^a-zA-Z0-9]+', ' ', 'g'))
                 ) as curated
          from unnest(kws) as t
        ) n
      ) v0
    ) q;

    if short_terms is not null then
      insert into public.job_field_provenance (job_id, column_name, outcome, reason, value_text, job_field_group, model, prompt_version, body_hash)
      select p_job_id, 'skills', 'refused', 'term too short to ground by whole-token match', t, p_field_group, e.model, e.prompt_version, e.body_hash
      from unnest(short_terms) as t;
      v_r := v_r + coalesce(array_length(short_terms, 1), 0);
    end if;

    if unstated is not null then
      insert into public.job_field_provenance (job_id, column_name, outcome, reason, value_text, job_field_group, model, prompt_version, body_hash)
      select p_job_id, 'skills', 'refused', 'term not stated in the posting', t, p_field_group, e.model, e.prompt_version, e.body_hash
      from unnest(unstated) as t;
      v_r := v_r + coalesce(array_length(unstated, 1), 0);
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

-- Claimed by the worker, never promoted: an 'ok' enrichment row with no promoted provenance for its group. Small by
-- construction (it is the gap, not the population) and it reads job_field_provenance by its (job_id, field_group,
-- outcome) index. security_invoker so the view cannot read past the caller's own grants.
create or replace view public.job_promotion_gap
with (security_invoker = on) as
select e.job_id,
       e.field_group,
       e.model,
       e.prompt_version,
       e.updated_at as enriched_at
from public.job_enrichment e
where e.status = 'ok'
  and not exists (
    select 1 from public.job_field_provenance p
    where p.job_id = e.job_id
      and p.job_field_group = e.field_group
      and p.outcome = 'promoted'
  );

-- A view cannot carry RLS; its access is its own ACL plus security_invoker above, which makes it read the base
-- tables as the caller. Both base tables are closed to anon and authenticated, so the view inherits that closure.
revoke all on table public.job_promotion_gap from anon, authenticated;
grant select on table public.job_promotion_gap to service_role;

-- File-local, as in c and d: this file replaces the function, so it closes it again.
revoke execute on function public.promote_extraction(uuid, text) from public;
revoke execute on function public.promote_extraction(uuid, text) from anon, authenticated;
grant execute on function public.promote_extraction(uuid, text) to service_role;

-- ROLLBACK (run manually, in order)
--   drop view if exists public.job_promotion_gap;
--   -- the function reverts to the 20261228f version: re-apply 20261228f_promote_skills_grounded.sql
--   NOTE: that revert re-opens the substring match this file closes; it is the previous state, not a fix.
