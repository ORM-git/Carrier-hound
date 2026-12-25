-- 20261225f_jobs_pool_canary_view.sql
--
-- The read surface for drift, so the table can be watched from 29 Dec without the read path existing.
--
-- Why a view and not a script only
-- --------------------------------
-- The numbers have to be readable by anything: the health probe, a SQL editor, a person. A view is the cheapest
-- surface that is also stable, and scripts/job-pool-canary.ts only formats it.
--
-- What it answers
-- ---------------
-- 1. drift_narrow_missing: active jobs with no narrow row. This is the number that says the fill or the trigger
--    missed something. It must be 0 after the backfill and must not grow.
-- 2. drift_narrow_orphan: narrow rows with no active job. Must be 0; a non-zero value means a delete path bypassed
--    the trigger (a TRUNCATE, a disabled trigger, a bulk load with triggers off).
-- 3. The population itself, per work_model and per place key, plus the no-city bucket, so a shape that starts
--    returning nothing can be traced to a population change rather than a code change.
-- 4. work_model_populated: how many narrow rows actually carry a work_model. The read path must not assume it.
--
-- Cost: three counts over jobs (index-only on the PK plus a status predicate) and two group-bys on a table with a
-- (work_model, posted_at) index. It is a read-only view, so nothing runs it unless asked.
--
-- Access. Views are tables for grants, and an ordinary view runs as its OWNER, so RLS on job_pool does not gate them
-- (10 of the 11 views already in this tree are plain views with grants rather than security_invoker, so this follows
-- the tree's own pattern). The reader is a service-role script; anon and authenticated have no business seeing the
-- corpus census, so they lose it here.
revoke all on table public.job_pool_canary from public, anon, authenticated;
revoke all on table public.job_pool_by_work_model from public, anon, authenticated;
revoke all on table public.job_pool_top_places from public, anon, authenticated;
grant select on table public.job_pool_canary to service_role;
grant select on table public.job_pool_by_work_model to service_role;
grant select on table public.job_pool_top_places to service_role;

-- ROLLBACK: DROP VIEW IF EXISTS public.job_pool_canary; DROP VIEW IF EXISTS public.job_pool_by_work_model;
--           DROP VIEW IF EXISTS public.job_pool_top_places;

CREATE OR REPLACE VIEW public.job_pool_canary AS
SELECT
  (SELECT count(*) FROM public.jobs j
     WHERE j.status = 'active' AND j.is_active IS NOT FALSE
       AND NOT EXISTS (SELECT 1 FROM public.job_pool p WHERE p.job_id = j.id))          AS drift_narrow_missing,
  (SELECT count(*) FROM public.job_pool p
     WHERE NOT EXISTS (SELECT 1 FROM public.jobs j
                        WHERE j.id = p.job_id AND j.status = 'active' AND j.is_active IS NOT FALSE)) AS drift_narrow_orphan,
  (SELECT count(*) FROM public.job_pool)                                               AS narrow_rows,
  (SELECT count(*) FROM public.job_pool WHERE place_key IS NULL)                        AS no_place_key,
  (SELECT count(*) FROM public.job_pool WHERE work_model IS NOT NULL)                   AS work_model_populated;

-- The two group-bys the script prints, as separate views so the canary stays one row of scalars above and the
-- per-bucket numbers can be read on their own.
CREATE OR REPLACE VIEW public.job_pool_by_work_model AS
SELECT COALESCE(work_model, '(none)') AS work_model, count(*) AS rows
FROM public.job_pool
GROUP BY 1
ORDER BY rows DESC;

CREATE OR REPLACE VIEW public.job_pool_top_places AS
SELECT COALESCE(place_key, '(no city)') AS place_key, count(*) AS rows
FROM public.job_pool
GROUP BY 1
ORDER BY rows DESC
LIMIT 40;
