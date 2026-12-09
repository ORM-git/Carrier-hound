-- READONLY capture (QA2 r407): live facts needed to choose the index design. Owner-run; each statement alone.
-- 1) Types + nullability (country_code known bpchar; confirm the rest):
SELECT column_name, data_type, udt_name, is_nullable FROM information_schema.columns
WHERE table_schema='public' AND table_name='jobs'
  AND column_name IN ('posted_at','country_code','job_type','location','status','is_active','source_type','skills');
-- 2) posted_at NULL fraction among active rows (drives NULLS LAST index choice):
SELECT count(*) FILTER (WHERE posted_at IS NULL) AS null_posted_at, count(*) AS active_total
FROM public.jobs WHERE status='active' AND is_active=true;
-- 3) Recency skew of the cmtest1 match set (drives early-stop vs bitmap choice):
--    matches in the newest 50k active rows by posted_at vs matches overall:
WITH shape AS (
  SELECT * FROM public.jobs j
  WHERE j.status='active' AND j.is_active=true AND (j.source_type IS NULL OR j.source_type<>'jobspy')
    AND (j.country_code='IN' OR (j.location ILIKE '%India%' AND j.location NOT ILIKE '%Indiana%'))
    AND (j.job_type='full-time' OR j.job_type='full_time')
)
SELECT (SELECT count(*) FROM shape) AS matched_total,
       (SELECT count(*) FROM shape s WHERE s.posted_at >=
          (SELECT min(posted_at) FROM (SELECT posted_at FROM public.jobs
            WHERE status='active' AND is_active=true AND posted_at IS NOT NULL
            ORDER BY posted_at DESC LIMIT 50000) recent)) AS matched_in_newest_50k;
-- 4) Live index definitions on jobs (confirm idx_jobs_active_posted_at_desc NULLS handling + what exists):
SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public' AND tablename='jobs' ORDER BY 1;
-- 5) pg_trgm availability (needed only for the location-ilike bitmap branch):
SELECT extname, extversion FROM pg_extension WHERE extname IN ('pg_trgm','pg_stat_statements');
-- 6) OPTIONAL, only if pg_stat_statements is enabled: live query shapes + timings hitting the RPC:
SELECT query, calls, round(mean_exec_time::numeric,1) AS mean_ms, round(max_exec_time::numeric,1) AS max_ms
FROM pg_stat_statements WHERE query ILIKE '%jobs_without_excluded_skills%' ORDER BY mean_exec_time DESC LIMIT 10;
