-- 20261225d_capture_jobs_matching_job_function_filter_prod.sql
-- Capture of public.jobs_matching_job_function_filter exactly as it runs in production
-- on 2026-12-25. It is NOT a change: applying it is a no-op against production.
--
-- WHY THIS FILE EXISTS: the repo's 20261220c:27-33 describes a DIFFERENT version of
-- this function - that one carries `SET search_path TO ''`. Production does not:
--   pg_proc.proconfig IS NULL, prosecdef = false, provolatile = 's',
--   src_md5 = e8fb5a9dfdc30a52cfec5633eec47635, src_len = 1422.
-- The two differ in the SET clause and in the body. 20261220c is stale; this is what runs.
-- Same name, same identity arguments, same return type as the repo version.

CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_filter(p_category text[] DEFAULT NULL::text[], p_section text[] DEFAULT NULL::text[], p_pill text[] DEFAULT NULL::text[])
 RETURNS SETOF jobs
 LANGUAGE sql
 STABLE
AS $function$
  -- Membership is a tag lookup, so a job with several functions is returned for each of them. The jobs-driven scan
  -- is deliberate: the caller's ORDER BY and LIMIT walk a jobs index and the EXISTS is one primary-key probe per row,
  -- which is the shape that made the single-column filter fast.
  select j.* from public.jobs j
   where j.is_active
     and p_pill is not null
     and exists (select 1 from public.job_function_tags t
                  where t.job_id = j.id
                    and t.pill = any (p_pill)
                    and (p_category is null or t.category = any (p_category))
                    and (p_section  is null or t.section  = any (p_section)))
  union all
  select j.* from public.jobs j
   where j.is_active
     and p_pill is null
     and p_category is not null
     and exists (select 1 from public.job_function_tags t
                  where t.job_id = j.id
                    and t.category = any (p_category)
                    and (p_section is null or t.section = any (p_section)))
  union all
  select j.* from public.jobs j
   where j.is_active
     and p_pill is null
     and p_category is null
     and p_section is not null
     and exists (select 1 from public.job_function_tags t
                  where t.job_id = j.id and t.section = any (p_section))
  union all
  -- All three arguments null: refuse, do not perform.
  select j.* from public.jobs j where false;
$function$

