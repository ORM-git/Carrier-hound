-- ============================================================================
-- 20261203_row44_company_logo_backfill   NOT APPLIED - SHOW ONLY, the owner runs it by hand.
--
-- Classifies every company with active jobs (same rules as scripts/analysis/row44-logo-backfill.ts) and fills:
--   stored_job_logo  companies.logo_url <- eligible jobs.logo_url keyed to the same company id (only when NULL)
--   stored_domain    enqueue_company_logos(): domain, then careers_url, through the existing repair worker
--   board_probe      enqueue_company_logos(): Greenhouse/Ashby/Lever board metadata; an attempt, may find nothing
-- job_url_domain is REVIEW ONLY (a job URL can be an unlisted vendor): preview with
--   npx tsx scripts/repair-company-logos.ts --limit 20 --verify 0 --ids <uuids>
-- vendor_gap, ats_only, no_domain and under_review are never filled. SQL fetches nothing and invents no domain.
--
-- Needs 20261122_company_logo_contract and 20261123_company_logo_review_state (it stops if they are missing).
-- Default is a DRY RUN: it changes no row and the last SELECT prints the would-fill counts. To apply, set
-- row44.apply to 'on' and run the whole file again.
-- Idempotent: a second run finds the copied rows hosted and the enqueued rows already queued.
-- Enqueued rows wait until the repair worker runs; LOGO_REPAIR_ENABLED is not touched here.
-- CAUTION: claim_company_logo_batch also claims rows with logo_status NULL, so leaving vendor_gap rows out of
-- this file does not stop the sweep from taking them. Fix ATS_HOST_KEYWORDS before enabling the worker.
--
-- EXPORT (read only) for the offline dry run; download as JSON:
--   SELECT c.id, c.name, c.slug, c.domain, c.careers_url, c.ats_type, c.logo_url, c.logo_status,
--          public.company_logo_blocked(c.id) AS blocked, count(DISTINCT j.id)::int AS active_jobs,
--          to_json(array_agg(DISTINCT substring(u.url FROM '^https?://[^/?#]+')) FILTER (WHERE u.url ~ '^https?://')) AS job_urls,
--          to_json(array_agg(DISTINCT j.logo_url) FILTER (WHERE j.logo_url IS NOT NULL)) AS job_logo_urls
--     FROM public.companies c
--     JOIN public.jobs j ON j.company_id = c.id AND j.status = 'active' AND j.is_active
--     CROSS JOIN LATERAL (VALUES (j.apply_url), (j.source_url)) AS u(url)
--    GROUP BY c.id ORDER BY c.id;
-- ============================================================================

SELECT set_config('row44.origin', 'https://YOUR-PROJECT-REF.supabase.co', false);  -- EDIT
SELECT set_config('row44.apply', 'off', false);                                    -- 'on' applies

DO $$
BEGIN
  IF current_setting('row44.origin') !~ '^https://[^/?#]+$' OR current_setting('row44.origin') LIKE '%YOUR-PROJECT-REF%' THEN
    RAISE EXCEPTION 'row44: set row44.origin to the project origin first';
  END IF;
  IF to_regprocedure('public.enqueue_company_logos(uuid[],text)') IS NULL
     OR to_regprocedure('public.company_logo_hash_rejected(uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'row44: 20261122 and 20261123 must be applied first';
  END IF;
END $$;

-- Mirrors ATS_HOST_KEYWORDS (logoResolver.ts:216) as of 3 Dec 2026; hosts added there later are still refused by the worker itself.
CREATE OR REPLACE FUNCTION pg_temp.row44_is_ats(h text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT EXISTS (SELECT 1 FROM unnest(ARRAY[
    'greenhouse.io', 'lever.co', 'ashbyhq.com', 'recruitee.com', 'smartrecruiters.com', 'workable.com',
    'careerpuck.com', 'rippling-ats.com', 'rippling.com', 'myworkdayjobs.com', 'icims.com', 'breezy.hr',
    'bamboohr.com', 'jazz.co', 'jazzhr.com', 'ashbyprd.com', 'google.com', 'greenhouse.com',
    'imagedelivery.net', 'cloudflare.net', 'cloudflarestatus.com', 'arbeitnow.com', 'hiring.cafe', 'indeed.com',
    'linkedin.com', 'glassdoor.com', 'ziprecruiter.com', 'builtin.com', 'wellfound.com', 'angel.co',
    'visualwebsiteoptimizer.com', 'typekit.net', 'osano.com', 'sng.link', 'youtu.be', 'youtube.com',
    'remoteok.com', 'remoteok.io', 'weworkremotely.com', 'remotive.com', 'remotive.io', 'himalayas.app',
    'jobicy.com', 'workingnomads.com', 'remote.co', 'adzuna.com', 'adzuna.co.uk', 'adzuna.in',
    'monster.com', 'simplyhired.com', 'dice.com', 'jooble.org', 'careerjet.com', 'otta.com',
    'welcometothejungle.com', 'levels.fyi', 'greenhouse-cdn.com', 'myworkdaysite.com', 'jobvite.com', 'teamtailor.com',
    'teamtailor-cdn.com', 'join.com', 'jobs.personio.de', 'jobs.personio.com', 'pinpointhq.com', 'applytojob.com',
    'taleo.net', 'successfactors.com', 'ultipro.com', 'recruiting.paylocity.com', 'lever-client-logos.s3.us-west-2.amazonaws.com'
  ]) k WHERE h = k OR right(h, length(k) + 1) = '.' || k);
$$;

-- Mirrors RESOLVER_GAP_HOSTS (scripts/analysis/row44-logo-backfill.ts).
CREATE OR REPLACE FUNCTION pg_temp.row44_is_gap(h text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT EXISTS (SELECT 1 FROM unnest(ARRAY[
    'keka.com', 'gem.com', 'zohorecruit.com', 'zohorecruit.in', 'zohorecruit.eu', 'eightfold.ai',
    'oraclecloud.com', 'successfactors.eu', 'homerun.co', 'freshteam.com', 'comeet.com', 'comeet.co',
    'ashbyhq.net', 'ycombinator.com', 'naukri.com', 'careermonke.com', 'netlify.app'
  ]) k WHERE h = k OR right(h, length(k) + 1) = '.' || k);
$$;

-- Host of a URL or bare domain; NULL for anything that is not a plain hostname.
CREATE OR REPLACE FUNCTION pg_temp.row44_host(raw text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN h ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$' AND h !~ '^[0-9.]+$' THEN h END
    FROM (SELECT rtrim(regexp_replace(regexp_replace(lower(btrim(raw)), '^[a-z]+://', ''), '(:[0-9]+)?([/?#].*)?$', ''), '.') AS h) s;
$$;

-- Would the resolver accept this host as an employer domain?
CREATE OR REPLACE FUNCTION pg_temp.row44_accepts(h text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT h IS NOT NULL AND NOT pg_temp.row44_is_ats(h);
$$;

DROP TABLE IF EXISTS pg_temp.row44_plan;
CREATE TEMP TABLE row44_plan AS
WITH job AS (
  SELECT j.company_id,
         count(DISTINCT j.id)::int AS active_jobs,
         bool_or(pg_temp.row44_is_gap(pg_temp.row44_host(u.url))) AS any_gap,
         bool_or(pg_temp.row44_accepts(pg_temp.row44_host(u.url))) AS any_employer,
         bool_or(pg_temp.row44_is_ats(pg_temp.row44_host(u.url))) AS any_ats,
         min(j.logo_url) FILTER (WHERE public.company_logo_eligible(j.logo_url, current_setting('row44.origin'))
                                   AND position('/company-logos/' || j.company_id::text IN lower(j.logo_url)) > 0
                                   AND NOT COALESCE(public.company_logo_hash_rejected(j.company_id, substring(j.logo_url FROM '/([0-9a-fA-F]{64})\.')), false)) AS job_logo
    FROM public.jobs j
    CROSS JOIN LATERAL (VALUES (CASE WHEN j.apply_url ~* '^https?://' THEN j.apply_url END),
                               (CASE WHEN j.source_url ~* '^https?://' THEN j.source_url END)) AS u(url)
   WHERE j.status = 'active' AND j.is_active = true AND j.company_id IS NOT NULL
   GROUP BY j.company_id
), ev AS (
  SELECT c.id, c.slug, lower(btrim(c.ats_type)) AS ats, c.logo_url, c.logo_status, job.*,
         pg_temp.row44_host(c.domain) AS d,
         CASE WHEN c.careers_url ~* '^https?://' THEN pg_temp.row44_host(c.careers_url) END AS cu
    FROM public.companies c JOIN job ON job.company_id = c.id
), cls AS (
  SELECT ev.*, CASE
    WHEN public.company_logo_blocked(id) THEN 'under_review'
    WHEN public.company_logo_eligible(logo_url, current_setting('row44.origin')) AND logo_status IS DISTINCT FROM 'pending' THEN 'hosted'
    WHEN logo_url IS NULL AND job_logo IS NOT NULL THEN 'stored_job_logo'
    -- the resolver takes the first stored value it accepts, so a vendor host there wins over a good later one
    WHEN pg_temp.row44_accepts(d) THEN CASE WHEN pg_temp.row44_is_gap(d) THEN 'vendor_gap' ELSE 'stored_domain' END
    WHEN pg_temp.row44_accepts(cu) THEN CASE WHEN pg_temp.row44_is_gap(cu) THEN 'vendor_gap' ELSE 'stored_domain' END
    WHEN any_gap THEN 'vendor_gap'
    WHEN any_employer THEN 'job_url_domain'
    WHEN btrim(slug) <> '' AND ats IN ('greenhouse', 'ashby', 'lever') THEN 'board_probe'
    WHEN any_ats OR pg_temp.row44_is_ats(d) OR pg_temp.row44_is_ats(cu) THEN 'ats_only'
    ELSE 'no_domain' END AS class
    FROM ev
)
SELECT id, class, active_jobs, job_logo, false AS applied,
       CASE WHEN class = 'stored_job_logo' THEN 'copy'
            WHEN class IN ('stored_domain', 'board_probe') AND (logo_status IS NULL OR logo_status = 'hosted') THEN 'enqueue'
            WHEN class = 'job_url_domain' AND (logo_status IS NULL OR logo_status = 'hosted') THEN 'review'
            ELSE 'none' END AS action
  FROM cls;

DO $$
BEGIN
  IF current_setting('row44.apply') <> 'on' THEN
    RETURN;
  END IF;
  WITH upd AS (
    UPDATE public.companies c
       SET logo_url = p.job_logo, logo_status = 'hosted', logo_source = 'row44-job-logo-copy',
           logo_hash = lower(substring(p.job_logo FROM '/([0-9a-fA-F]{64})\.')), logo_verified_at = NULL, logo_next_attempt_at = NULL
      FROM pg_temp.row44_plan p
     WHERE p.id = c.id AND p.action = 'copy' AND c.logo_url IS NULL
       AND (c.logo_claimed_until IS NULL OR c.logo_claimed_until < now())
       AND NOT public.company_logo_blocked(c.id)
    RETURNING c.id
  )
  UPDATE pg_temp.row44_plan p SET applied = true FROM upd WHERE upd.id = p.id;

  PERFORM public.enqueue_company_logos(
    (SELECT array_agg(id) FROM pg_temp.row44_plan WHERE action = 'enqueue'), current_setting('row44.origin'));
  UPDATE pg_temp.row44_plan p SET applied = true FROM public.companies c
   WHERE c.id = p.id AND p.action = 'enqueue' AND c.logo_status = 'pending';
END $$;

-- Dry-run / result table (last statement, so the SQL editor shows it).
SELECT class, count(*)::int AS companies, sum(active_jobs)::int AS active_jobs,
       count(*) FILTER (WHERE action = 'copy')::int AS would_copy,
       count(*) FILTER (WHERE action = 'enqueue')::int AS would_enqueue,
       count(*) FILTER (WHERE action = 'review')::int AS review_first,
       count(*) FILTER (WHERE applied)::int AS applied
  FROM pg_temp.row44_plan GROUP BY class ORDER BY class;

-- ============================================================================
-- VERIFY (after applying, and again after the worker has run):
--   SELECT public.company_logo_coverage('https://YOUR-PROJECT-REF.supabase.co');   -- also reports orphan_links (jobs with no company)
--   SELECT count(*) FROM public.companies WHERE logo_source = 'row44-job-logo-copy';            -- = copies applied
--   SELECT logo_status, logo_failure_reason, count(*) FROM public.companies GROUP BY 1, 2 ORDER BY 3 DESC;
--   -- re-run this file with row44.apply 'off': would_copy and would_enqueue must both be 0.
--   -- no vendor domain was stored by the worker (expect 0 rows):
--   SELECT id, name, domain, logo_url FROM public.companies WHERE logo_status = 'hosted' AND domain ~ '(^|\.)(keka|gem|eightfold|zohorecruit|oraclecloud)\.(com|ai|in|eu)$';
--
-- ROLLBACK (manual):
--   UPDATE public.companies SET logo_url = NULL, logo_hash = NULL, logo_status = NULL, logo_source = NULL WHERE logo_source = 'row44-job-logo-copy';
--   NOTE: queued rows need no restore; pending with no attempt only means "due for the worker".
--   Storage objects are never touched.
-- ============================================================================
