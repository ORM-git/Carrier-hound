-- 20261223a_job_function_facet_counts_cost.sql
--
-- The filter sheet's facets read does not answer. Measured on production 23 Dec 2026, twice, on two different cold
-- colos: GET /api/jobs/job-functions answered 503 {"ok":false,"error":"timeout"} after 12.1s, which is the route's own
-- FACETS_DEADLINE_MS. The sheet reads its categories, sections and pills from that answer, so with this function slow
-- the sheet cannot enumerate sections at all, and the section filter has nothing to offer a reader.
--
-- Why it is slow, from the function this replaces (20261220c): it LEFT JOINs EVERY active row in the corpus to
-- public.job_function_pill_map on lower(btrim(title)) and groups the joined result. Two costs that both scale with the
-- corpus:
--   1. the join key is an expression on a column with no index, so the join is a per-row probe over ~700k rows;
--   2. the aggregate is taken AFTER the join, so every row is joined whether or not its title has a pill, and rows
--      that carry no job-function classification (no category) are joined and grouped too - the route then discards
--      them, because a row with no category belongs to no section.
--
-- Two changes, and neither alters the answer:
--   1. a partial covering index on the three columns the aggregate reads, so the group can be answered from the index
--      without touching the heap;
--   2. the rows are grouped per (title, category, section) BEFORE the join, over classified rows only, and the pill
--      join then runs over one row per title instead of one row per job.
--
-- The rows the function returns are the same, and the caller sees no difference: a row with a null category or a null
-- section was already dropped by the route (`if (!row.category || !row.section) continue`), and a null-category row can
-- never match the pill join (`p.category = j.job_function_category` is never true for NULL). The parity cell in
-- src/lib/jobs/__tests__/jobFunctionFacetCountsCost.test.ts runs both definitions over the same rows and compares the
-- output, and asserts the new plan reads the index instead of scanning the table.
--
-- Signature, return columns, grants and volatility are unchanged: this is the same function with a cheaper plan, so
-- nothing that calls it has to change.
--
-- ROLLBACK (manual, in the SQL editor): re-apply the CREATE OR REPLACE from 20261220c, then
--   DROP INDEX IF EXISTS public.jobs_job_function_facets_idx;

-- ============================================================================
-- 1. The index the aggregate can be answered from (built by hand, not here)
-- ============================================================================
--
-- Partial on is_active and a non-null category: those are exactly the rows the function groups now, and the predicate
-- keeps the index to the classified part of the corpus. The third key is the expression the pill join reads, so the
-- join can be served from the same index.
--
-- The index is built by hand, CONCURRENTLY, before this migration runs. A plain
-- CREATE INDEX inside a migration takes a SHARE lock on public.jobs and blocks every reader and writer for
-- the duration, and the repo's index-lock policy refuses any new migration that does it. The statement is:
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_job_function_facets_idx
--     ON public.jobs (job_function_category, job_function_section, lower(btrim(title)))
--     WHERE is_active AND job_function_category IS NOT NULL;
--
-- This block checks it is there and valid, and never fails the migration because of it: an index that is
-- missing is a performance problem, not a schema one, and failing here would block every later migration.

DO $$
DECLARE
  idx_state "char";
BEGIN
  SELECT i.indisvalid::int::"char"
    INTO idx_state
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
   WHERE c.relname = 'jobs_job_function_facets_idx';

  IF idx_state IS NULL THEN
    RAISE NOTICE 'jobs_job_function_facets_idx is absent. The function is correct but slow: build it CONCURRENTLY (statement in the header of this migration).';
  ELSIF idx_state = 'f' THEN
    RAISE WARNING 'jobs_job_function_facets_idx exists but is INVALID. It costs every write and serves no read. Drop it CONCURRENTLY and rebuild it.';
  ELSE
    RAISE NOTICE 'jobs_job_function_facets_idx present and valid.';
  END IF;
END
$$;

-- ============================================================================
-- 2. The function, grouped before the join and over classified rows only
-- ============================================================================

CREATE OR REPLACE FUNCTION public.job_function_facet_counts(
  p_category text[] DEFAULT NULL,
  p_section  text[] DEFAULT NULL
)
RETURNS TABLE (category text, section text, pill text, jobs bigint)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  WITH per_title AS MATERIALIZED (
    SELECT lower(btrim(j.title)) AS title_key,
           j.job_function_category AS category,
           j.job_function_section  AS section,
           count(*)::bigint        AS jobs
    FROM public.jobs j
    WHERE j.is_active
      AND j.job_function_category IS NOT NULL
      AND (p_category IS NULL OR j.job_function_category = ANY (p_category))
      AND (p_section  IS NULL OR j.job_function_section  = ANY (p_section))
    GROUP BY 1, 2, 3
  )
  SELECT t.category,
         t.section,
         p.pill,
         sum(t.jobs)::bigint AS jobs
  FROM per_title t
  LEFT JOIN public.job_function_pill_map p
    ON p.title_key = t.title_key
   AND p.category = t.category
  GROUP BY 1, 2, 3;
$function$;

COMMENT ON FUNCTION public.job_function_facet_counts(text[], text[]) IS
  'Section and pill counts for the filter sheet. Grouped per title over classified active rows, then joined to the pill map on the title expression - the same answer as 20261220c, without joining every row in the corpus. A null pill row is the section total.';

REVOKE ALL ON FUNCTION public.job_function_facet_counts(text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_facet_counts(text[], text[]) TO service_role;
