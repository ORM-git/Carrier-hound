-- 20261230b_public_jobs_views.sql
--
-- Reproduces `jobs_feed_public`, a view that exists in production and nowhere in this repository. The definition is
-- production's own pg_get_viewdef output, supplied verbatim on 30 Dec 2026; nothing here is tidied, reordered or
-- improved.
--
-- ONE VIEW HERE, NOT TWO (30 Dec 2026). `job_promotion_gap` was in this file and has moved to the end of
-- 20261230c_undeclared_tables.sql, which is the file that creates the two tables it reads. The ordering is why: files
-- sort by name, so 20261230b runs BEFORE 20261230c, and the guard around that view would have taken its
-- "dependencies absent" branch on every fresh build - leaving the build with one of the two views silently missing and
-- nothing red. A migration that depends on a later file's objects is a migration that only works on production.
--
-- Why this matters even though nothing in the repository names the view (zero hits for `jobs_feed_public` across every
-- .ts, .tsx and .sql file): a view whose definition lives only in production cannot be reviewed, cannot be diffed, and
-- cannot be rebuilt. Whether it has a reader today is a separate question from whether its definition should be in the
-- tree. It should.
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



-- ===============================================================================================================
-- ROLLBACK. One view and nothing else:
--   drop view if exists public.jobs_feed_public;
-- Dropping it returns a database built from history to the state it had before this file: no reader in the repository
-- names the view (zero hits across every .ts, .tsx and .sql file), and production's own definition is untouched by a
-- rollback here because production already had the view before this file existed.
-- ===============================================================================================================
