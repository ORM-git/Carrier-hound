-- ============================================================================
-- Migration: 20261214c_user_preferences_included_skills
-- Include skills: the mirror of the existing excluded_skills column.
-- NOT applied by deploy - the owner runs it.
--
-- A job is kept when it lists at least one included skill. A job that lists no
-- skills cannot match an include, so it is left out - the control says so.
-- The filter itself is applied in memory by /api/jobs/search and
-- /api/jobs/recommended from jobs.skills (the same list Exclude already reads),
-- gated by CM_INCLUDED_SKILLS=1. This migration only stores the reader's list.
--
-- RUN ORDER: 1) PRE-CHECK  2) this file  3) POST-CHECK
-- ============================================================================

-- PRE-CHECK (expect 0):
--   SELECT count(*) FROM information_schema.columns
--    WHERE table_schema='public' AND table_name='user_preferences' AND column_name='included_skills';

BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.user_preferences ADD COLUMN IF NOT EXISTS included_skills text[];
COMMIT;

-- POST-CHECK (expect 1 column, 0 rows):
--   SELECT column_name FROM information_schema.columns
--    WHERE table_schema='public' AND table_name='user_preferences' AND column_name='included_skills';
--   SELECT count(*) FROM public.user_preferences WHERE included_skills IS NOT NULL AND cardinality(included_skills) > 50;
--
-- COVERAGE OF THE FILTER ITSELF (what an include can match today, measured 14 Dec 2026):
--   SELECT count(*) FILTER (WHERE skills IS NOT NULL AND cardinality(skills) > 0)::numeric / count(*)::numeric AS jobs_with_skills
--     FROM public.jobs WHERE is_active = true;   -- measured 33.6% on a 3,000-job sample
--
-- ROLLBACK:
--   ALTER TABLE public.user_preferences DROP COLUMN IF EXISTS included_skills;
