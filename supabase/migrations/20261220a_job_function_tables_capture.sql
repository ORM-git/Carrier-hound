-- 20261220a_job_function_tables_capture.sql
--
-- Brings the job-function tables into the migrations, and closes a write hole on both of them.
--
-- The three job_function columns on public.jobs, public.job_function_title_map and
-- public.job_function_staging were created directly in production on 18-19 Dec 2026 while the
-- backfill was being built, so this directory and production disagreed. Every statement here is
-- IF NOT EXISTS: on production this changes nothing except the grants and RLS at the bottom; on a
-- fresh database it reproduces the schema the backfill and the pill pass expect.
--
-- The hole, measured 20 Dec 2026: both tables were created with RLS off and the default Supabase
-- grants, so the anon and authenticated roles held SELECT, INSERT, UPDATE, DELETE and TRUNCATE on
-- them. The anon key ships in the browser bundle, so anyone could read the title map, or empty the
-- staging queue and the map. Nothing in the app reads either table; both are written only by the
-- backfill, which runs as service_role or as the table owner. The fix is the internal-table shape
-- used elsewhere in this directory: RLS on, no policies, grants revoked from anon and
-- authenticated, service_role keeps its grants.
--
-- RLS is enabled but deliberately NOT forced: the backfill also runs as the table owner, and
-- FORCE would put the owner under the (empty) policy set and stop it writing.
--
-- ROLLBACK (manual, in the SQL editor) - to undo the grant change only:
--   ALTER TABLE public.job_function_staging DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.job_function_title_map DISABLE ROW LEVEL SECURITY;
--   GRANT ALL ON TABLE public.job_function_staging TO anon, authenticated;
--   GRANT ALL ON TABLE public.job_function_title_map TO anon, authenticated;
-- The schema part is undone by dropping the two tables and the three columns, which also throws
-- away the backfill's remaining queue and its title map. Do not do that to undo the grants.

-- ============================================================================
-- 1. The three columns the backfill writes on public.jobs
-- ============================================================================

ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS job_function_category text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS job_function_section  text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS job_function_source   text;

COMMENT ON COLUMN public.jobs.job_function_category IS
  'Jobright job-function category (19 values). NULL means not classified yet, or classified as Other, which carries no category.';
COMMENT ON COLUMN public.jobs.job_function_section IS
  'Jobright job-function section within job_function_category (85 values). NULL wherever there is no category.';
COMMENT ON COLUMN public.jobs.job_function_source IS
  'Which classifier wrote the row, e.g. rules:jobright-2026-12-18.v1. Set on every row the backfill touched, including Other rows that carry no category or section.';

-- ============================================================================
-- 2. The title map: one row per normalised title, the classifier's decision and the rule that fired
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.job_function_title_map (
  title_key  text PRIMARY KEY,
  category   text,
  section    text,
  rule       text,
  created_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS job_function_title_map_cat_idx
  ON public.job_function_title_map (category, section);

COMMENT ON TABLE public.job_function_title_map IS
  'One row per lower(btrim(title)) seen in public.jobs when the map was built. rule records which classifier branch fired (pill:, over:, family:, oldcat-only, unmapped, ...); the pill pass reads it only to know what the section assignment came from.';

-- ============================================================================
-- 3. The staging queue the backfill drains, one row per job still to write
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.job_function_staging (
  job_id   uuid PRIMARY KEY,
  category text,
  section  text,
  done     boolean DEFAULT false
);

COMMENT ON TABLE public.job_function_staging IS
  'Backfill queue. done = false rows are still to write; the write statement marks a row done in the same transaction that updates public.jobs, so the queue and the jobs table cannot drift apart.';

-- ============================================================================
-- 4. Close the anon/authenticated write hole on both tables
-- ============================================================================

ALTER TABLE public.job_function_title_map ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_function_staging   ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.job_function_title_map FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.job_function_staging   FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.job_function_title_map TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.job_function_staging   TO service_role;
