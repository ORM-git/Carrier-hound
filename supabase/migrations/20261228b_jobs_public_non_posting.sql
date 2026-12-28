-- ==============================================================================
-- Migration: jobs_public hides non-posting rows (predicate only, a no-op until the writer lands)
-- STATUS: NOT APPLIED. Do not apply from this file without the pre-check below.
--
-- BASE: the definition below is the LIVE view, captured from production at 2026-12-28T05:53:39.494267+00:00
-- (jobs_public-live-20261228.sql, a single-statement pg_get_viewdef snapshot). It is not 20261216c and it is not
-- 20261203a: production has drifted past both. The city columns were the first drift, and experience_years_min /
-- experience_years_max were added live on 25 Dec, which is why 20261216c can no longer be applied at all - CREATE OR
-- REPLACE VIEW cannot drop the two columns it does not name.
--
-- EXACTLY THREE ADDITIONS to that capture: non_posting_reason and non_posting_version appended after
-- experience_years_max, and one clause added to the WHERE. The subscriptions LATERAL paywall, the gated location
-- (''::text for a non-payer), the five gated salary columns, the four city columns, the two years columns and
-- `WHERE jobs.is_active = true` are carried verbatim. `diff` of the definition below against the capture shows those
-- three and nothing else.
--
-- NOTHING SETS THE COLUMN YET, so this changes no row's visibility and no route's behaviour: with non_posting_reason
-- NULL on every row, `AND jobs.non_posting_reason IS NULL` is true for all of them. That is the safety argument for
-- landing it before the rule that fills it.
--
-- THE COLUMNS ARE NEW, not assumed: the SQL lane confirmed no column named like this exists on any table in public,
-- and jobs has 96 columns with no name containing "posting". The two statements below are real DDL.
--
-- PRE-CHECK (required, and it compares against the CAPTURE, not against this file):
--   SELECT pg_get_viewdef('public.jobs_public'::regclass, true);
-- It must return the body in jobs_public-live-20261228.sql exactly. If production differs, STOP and report it: the
-- capture is then stale, this file would replace a definition nobody has written down, and the difference is the
-- thing to understand before anything is replaced. Do not adjust the expectation to fit.
--
-- NEVER DROP VIEW: dropping it takes the grants with it and leaves a window where readers have no view.
--
-- Revert: replace the view with the capture's body verbatim plus the two appended columns (REPLACE cannot drop them),
-- then GRANT SELECT ON public.jobs_public TO anon, authenticated, service_role;
-- ==============================================================================

BEGIN;

alter table public.jobs add column if not exists non_posting_reason text;
alter table public.jobs add column if not exists non_posting_version text;

comment on column public.jobs.non_posting_reason is
  'Why this row is not a job posting (study_phrase | pipeline_phrase), written by scripts/quarantine-non-postings.ts. Null means the row is a posting as far as the rule can tell.';
comment on column public.jobs.non_posting_version is
  'The phrase-list version that made the decision, so a list change can be re-run and the rows it no longer covers can be cleared.';

CREATE OR REPLACE VIEW public.jobs_public AS
 SELECT jobs.id,
    jobs.title,
        CASE
            WHEN viewer.is_paid THEN jobs.location
            ELSE ''::text
        END AS location,
    jobs.remote,
    jobs.remote_scope,
    jobs.remote_eligibility,
    jobs.job_type,
    jobs.category,
    jobs.country,
    jobs.country_code,
    jobs.seniority,
    jobs.verified,
    jobs.source_type,
    jobs.first_seen_at,
    jobs.last_seen_at,
    jobs.discovered_at,
    jobs.posted_at,
    jobs.created_at,
    jobs.status,
    jobs.is_active,
    'Verified Employer'::text AS company,
        CASE
            WHEN viewer.is_paid THEN jobs.salary_text
            ELSE NULL::text
        END AS salary_text,
    NULL::text AS description,
    NULL::text AS apply_url,
    '{}'::text[] AS skills,
    jobs.role_category,
    COALESCE(jobs.top_keywords, '{}'::text[]) AS top_keywords,
    COALESCE(jobs.is_remote, jobs.remote, false) AS is_remote,
        CASE
            WHEN viewer.is_paid THEN jobs.salary_min
            ELSE NULL::numeric
        END AS salary_min,
        CASE
            WHEN viewer.is_paid THEN jobs.salary_max
            ELSE NULL::numeric
        END AS salary_max,
        CASE
            WHEN viewer.is_paid THEN jobs.currency
            ELSE NULL::text
        END AS currency,
        CASE
            WHEN viewer.is_paid THEN jobs.salary_period
            ELSE NULL::text
        END AS salary_period,
    jobs.city,
    jobs.city_source,
    jobs.city_metro,
    jobs.city_status,
    jobs.experience_years_min,
    jobs.experience_years_max,
    jobs.non_posting_reason,
    jobs.non_posting_version
   FROM jobs
     CROSS JOIN LATERAL ( SELECT COALESCE(( SELECT auth.role() AS role), ''::text) = 'service_role'::text OR COALESCE(( SELECT s.status = 'in_grace_period'::text AND s.grace_period_end > now() OR (s.status = ANY (ARRAY['active'::text, 'trialing'::text])) AND (s.current_period_end IS NULL OR s.current_period_end > now())
                   FROM subscriptions s
                  WHERE s.user_id = (( SELECT auth.uid() AS uid))
                  ORDER BY s.created_at DESC
                 LIMIT 1), false) AS is_paid) viewer
  WHERE jobs.is_active = true
    AND jobs.non_posting_reason IS NULL;

GRANT SELECT ON public.jobs_public TO anon, authenticated, service_role;

COMMIT;
