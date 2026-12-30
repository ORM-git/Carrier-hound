-- 20261230b_public_jobs_views.sql
--
-- Reproduces two views that exist in production and nowhere in this repository. Definitions are production's own
-- pg_get_viewdef output, supplied verbatim on 30 Dec 2026; nothing here is tidied, reordered or improved.
--
-- Why this matters even though nothing in the repository names either view (zero hits for `jobs_feed_public` and
-- `job_promotion_gap` across every .ts, .tsx and .sql file): a view whose definition lives only in production cannot be
-- reviewed, cannot be diffed, and cannot be rebuilt. Whether it has a reader today is a separate question from whether
-- its definition should be in the tree. It should.
--
-- CREATE OR REPLACE VIEW, so this is safe to run against production as written: identical definitions replace
-- themselves, and nothing is dropped. Applying it is the SQL lane's step.
--
-- No index is created here, so the blocking-index guard (scripts/test-migration-index-lock-safety.ts) does not apply.

-- ---------------------------------------------------------------------------------------------------------------
-- jobs_feed_public
-- 16 columns, in production's order: id first, source_type last. Filters on is_active = true and nothing else.
-- NOTE: this view does not select or filter `hidden`, so anything reading the view alone cannot exclude a
-- moderation-hidden row without joining back to jobs. That is a property of the production definition, and it is
-- reproduced here exactly rather than fixed in a schema-sync migration: adding `hidden` here would be a behaviour
-- change wearing a sync's clothes. See cm-hidden-write-only-card.md.
-- ---------------------------------------------------------------------------------------------------------------
create or replace view public.jobs_feed_public as
 SELECT id,
    title,
    location,
    category,
    remote,
    remote_scope,
    remote_eligibility,
    country_code,
    job_type,
    verified,
    posted_at,
    created_at,
    first_seen_at,
    status,
    is_active,
    source_type
   FROM public.jobs
  WHERE is_active = true;

-- ---------------------------------------------------------------------------------------------------------------
-- job_promotion_gap
--
-- Guarded, because it reads two tables that have no migration anywhere in this repository either:
-- `public.job_enrichment` and `public.job_field_provenance`. On production both exist and the view is created exactly
-- as production defines it. On a fresh build the tables are absent, and an unguarded CREATE would fail the whole
-- migration on a missing relation - which would be this file breaking a build over a dependency it cannot supply.
-- The guard is therefore not a convenience: it is the difference between "reproduce production" and "fail the build".
--
-- Those two tables are their own defect and are not created here. Creating a table from a view's dependencies would be
-- inventing the schema from its reader, which is how the repository got into this state.
-- ---------------------------------------------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.job_enrichment') is not null
     and to_regclass('public.job_field_provenance') is not null then
    execute $view$
      create or replace view public.job_promotion_gap as
       SELECT job_id,
          field_group,
          model,
          prompt_version,
          updated_at AS enriched_at
         FROM public.job_enrichment e
        WHERE status = 'ok'::text AND NOT (EXISTS ( SELECT 1
                 FROM public.job_field_provenance p
                WHERE p.job_id = e.job_id AND p.job_field_group = e.field_group AND p.outcome = 'promoted'::text))
    $view$;
  else
    raise notice 'job_promotion_gap not created: job_enrichment and/or job_field_provenance are absent from this database (neither has a migration in the repository)';
  end if;
end
$$;

-- ===============================================================================================================
-- ROLLBACK. Two views and nothing else, so the undo is two statements, run alone and in this order (the second
-- does not depend on the first, but dropping the guarded one first leaves the pair consistent if either fails):
--   drop view if exists public.job_promotion_gap;
--   drop view if exists public.jobs_feed_public;
-- Dropping them returns a database built from history to the state it had before this file: no reader in the
-- repository names either view (zero hits for both names across every .ts, .tsx and .sql file), and production's own
-- definitions are untouched by a rollback here because production already had both views before this file existed.
-- ===============================================================================================================
