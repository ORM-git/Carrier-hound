-- 20261225e_jobs_pool_sync_trigger.sql
--
-- Keeps public.job_pool in step with public.jobs. COPY ONLY: it reads no other table, calls no function, and does no
-- derivation. The single expression it computes is lower(btrim(city)), the same fold the table comment names.
--
-- Why a trigger and not the ingest
-- --------------------------------
-- There are two ingest writers (scripts/ingest.ts and scripts/scraper/engine.py) and a third path that writes jobs
-- directly (the taxonomy and city backfills). A shared TypeScript function cannot cover the Python lane or a SQL
-- backfill, so the single place has to be the table. This is the same rule 20261224a applied to the job-function
-- stamp, for the same reason.
--
-- Why it cannot become a second implementation of the place key
-- ------------------------------------------------------------
-- Because it does not implement one. place_key is lower(btrim(city)): a fold over a column that already exists. The
-- registry and alias resolution that will replace the location OR-chain is TypeScript, lives with the read path, and
-- is deliberately absent here. scripts/test-job-pool-projection-covers-trigger.ts fails if a column is added to the
-- table and not to this trigger, which is the drift guard for the copy list itself.
--
-- Failure mode
-- ------------
-- A copy trigger cannot fail except on the primary key, which the ON CONFLICT resolves, or on a column type change.
-- There is no exception handler on purpose: swallowing an error here would leave a narrow row silently stale, and the
-- drift is exactly what the canary exists to see. Ingest already reports a per-source write failure, so a broken
-- trigger is loud rather than quiet.
--
-- What it does on a row that leaves the active set
-- ------------------------------------------------
-- Deletes the narrow row. A job that is expired, deleted or deactivated has no business being a pool candidate, and
-- leaving it would make the read serve a row it can no longer hydrate.
--
-- ROLLBACK (one autocommit statement, outside a transaction):
--   DROP TRIGGER IF EXISTS trg_job_pool_sync ON public.jobs;
--   DROP FUNCTION IF EXISTS public.job_pool_sync_row();


CREATE OR REPLACE FUNCTION public.job_pool_sync_row()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public.job_pool WHERE job_id = OLD.id;
    RETURN OLD;
  END IF;

  -- A row leaves the narrow table when it stops being a candidate. Two spellings, both checked, because every writer
  -- in the tree sets them together today (ingest.ts:1536/1612/1747, expire-dead-links.ts:245,
  -- backfill-job-descriptions.ts:125 all write { is_active: false, status: 'expired' } in one statement) but nothing
  -- in the schema enforces that they stay together, and a narrow row the read would exclude is a candidate that
  -- cannot be hydrated. `IS FALSE` and not `IS NOT TRUE`: a NULL is_active is not a deactivation, and the public read
  -- path does not filter on it at all.
  IF NEW.status IS DISTINCT FROM 'active' OR NEW.is_active IS FALSE THEN
    DELETE FROM public.job_pool WHERE job_id = NEW.id;
    RETURN NEW;
  END IF;

  INSERT INTO public.job_pool (
    job_id, posted_at, first_seen_at, work_model, remote, remote_scope, remote_eligibility,
    job_type, title, location, country_code, city, place_key, category,
    job_function_category, job_function_section, salary_min, salary_max, pool_updated_at
  ) VALUES (
    NEW.id, NEW.posted_at, NEW.first_seen_at, NEW.work_model, NEW.remote, NEW.remote_scope, NEW.remote_eligibility,
    NEW.job_type, NEW.title, NEW.location, NEW.country_code, NEW.city, lower(btrim(NEW.city)), NEW.category,
    NEW.job_function_category, NEW.job_function_section, NEW.salary_min, NEW.salary_max, now()
  )
  ON CONFLICT (job_id) DO UPDATE SET
    posted_at             = EXCLUDED.posted_at,
    first_seen_at         = EXCLUDED.first_seen_at,
    work_model            = EXCLUDED.work_model,
    remote                = EXCLUDED.remote,
    remote_scope          = EXCLUDED.remote_scope,
    remote_eligibility    = EXCLUDED.remote_eligibility,
    job_type              = EXCLUDED.job_type,
    title                 = EXCLUDED.title,
    location              = EXCLUDED.location,
    country_code          = EXCLUDED.country_code,
    city                  = EXCLUDED.city,
    place_key             = EXCLUDED.place_key,
    category              = EXCLUDED.category,
    job_function_category = EXCLUDED.job_function_category,
    job_function_section  = EXCLUDED.job_function_section,
    salary_min            = EXCLUDED.salary_min,
    salary_max            = EXCLUDED.salary_max,
    pool_updated_at       = now();

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_job_pool_sync ON public.jobs;
CREATE TRIGGER trg_job_pool_sync
  AFTER INSERT OR UPDATE OF
    status, is_active, posted_at, first_seen_at, work_model, remote, remote_scope, remote_eligibility,
    job_type, title, location, country_code, city, category,
    job_function_category, job_function_section, salary_min, salary_max
  OR DELETE
  ON public.jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.job_pool_sync_row();

-- The function's grants. Postgres grants EXECUTE on a new function to PUBLIC by default, which the repo's function-grant
-- policy check exists to catch (20261223f: `revoke execute on function` is the form it greps for). service_role keeps
-- it because the trigger body runs as the invoking role and that is the only role that writes jobs.
revoke execute on function public.job_pool_sync_row() from public, anon, authenticated;
grant execute on function public.job_pool_sync_row() to service_role;
