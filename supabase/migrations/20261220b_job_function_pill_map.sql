-- 20261220b_job_function_pill_map.sql
--
-- public.job_function_pill_map: the Jobright pill for a title, resolved once so the filter sheet can
-- offer pills without every reader re-deriving them.
--
-- Why a table and not a column on public.jobs: a pill column would have to be filled on the 374,206
-- rows already classified, which is a second full pass over public.jobs at 48-94 KB of WAL per row
-- (measured 19-20 Dec), 18-35 GB, more than the whole remaining category backfill. Nothing in the
-- jobs table has to change for pills to work: the reader joins this table on the title it already has.
--
-- Why not derive it from job_function_title_map.rule at query time: the rule string says which
-- branch fired, and for 215,924 titles that branch is a section rule that carries no pill. The pill
-- for those titles is the result of testing that section's own pills against the title, which is a
-- computation, not a string. scripts/job-function-pill-map.mjs does the computation once and stores
-- the answer here; rule is left untouched.
--
-- What an empty table means: no pills, and the sheet falls back to the section for every job. The
-- fill is a separate step, so this migration can ship before the fill and nothing changes for
-- readers until the fill runs.
--
-- Ambiguous pills: five pill texts exist under two categories each (Network Engineer, Paralegal,
-- Project/Program Manager, Risk Analyst, Sales Engineer). A reader must resolve the pill against the
-- JOB's own job_function_category, not against this table's category column, because the two can
-- differ for rows written before the map settled.
--
-- ROLLBACK (manual, in the SQL editor):
--   DROP TABLE IF EXISTS public.job_function_pill_map;
-- Nothing reads the table before the reader change ships, and after it ships a missing table means
-- no pills and a section-level fallback, which is the pre-pill behaviour. The cost of undoing is the
-- fill run, not data.

CREATE TABLE IF NOT EXISTS public.job_function_pill_map (
  title_key  text PRIMARY KEY,
  category   text NOT NULL,
  section    text NOT NULL,
  pill       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The reader's access pattern is (category, section) to list the pills a section offers, and
-- title_key to resolve one job. title_key is the primary key; this index covers the first.
CREATE INDEX IF NOT EXISTS job_function_pill_map_cat_idx
  ON public.job_function_pill_map (category, section, pill);

ALTER TABLE public.job_function_pill_map ENABLE ROW LEVEL SECURITY;

-- Internal table: no anon or authenticated access at all, service_role only. The reader that needs
-- pills runs server-side with the service key, the same way the feed reads jobs.
REVOKE ALL ON TABLE public.job_function_pill_map FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.job_function_pill_map TO service_role;

COMMENT ON TABLE public.job_function_pill_map IS
  'Jobright pill per normalised job title, filled by scripts/job-function-pill-map.mjs. A title with no row here has no pill in Jobright''s list and the sheet falls back to its section.';
COMMENT ON COLUMN public.job_function_pill_map.category IS
  'The category the title was classified into. For ambiguous pills this can differ from the job''s own job_function_category; readers must use the job''s category to disambiguate.';
