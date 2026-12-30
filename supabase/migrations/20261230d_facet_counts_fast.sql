-- 20261230d_facet_counts_fast.sql
--
-- Replaces public.job_function_facet_counts with the definition production is now running.
--
-- Why: the deployed body was the pre-rank-1 version and took 110.5 s per call against a 150 s statement_timeout -
-- 28 s of headroom, and the sheet's counts are produced by that call. Three changes: count(DISTINCT t.job_id) became
-- count(*), which is exact because job_function_tags is keyed (job_id, rank) and only rank 1 is counted; the join to
-- jobs became an EXISTS so the active test no longer fetches the wide row; and rank = 1 was added, which the
-- repository already declared in 20261229g and production did not have.
--
-- Measured on production, same statement, before and after: 110,490.5 ms and 408 rows, then 3,151.6 ms and 407 rows.
-- The row difference is accounted for: 829 rank-2 rows exist, 62 of them point at inactive jobs so neither version
-- counted them, leaving 767 that the new rule stops counting, against a measured drop of 769 with two rows of live
-- ingest drift in between. The one facet that disappears is reachable only through a rank-2 row, which is the pill the
-- filter cannot serve anyway.
--
-- THIS TEXT IS pg_get_functiondef's OWN RENDERING, PASTED RATHER THAN RETYPED. A hand-written version of the same
-- intent differs in whitespace and in how the SET clauses are written, and then nobody can diff production against
-- the repository - which is the defect this migration exists to close. Do not reformat it.
--
-- SET statement_timeout TO '150s' is declared here on purpose: production carried it, 20261229g does not declare it,
-- and a body sync that drops it removes the cap that keeps this function from holding a connection indefinitely.
--
-- The COMMENT is a separate object and pg_get_functiondef does not carry it, so it is restated below; without it a
-- fresh build gets the body and no comment, and the two drift in the other direction.
--
-- Rollback: re-apply the definition in 20261229g (which is the pre-rank-1 body without the timeout), or restore
-- /workspace/notes/function-backups/job_function_facet_counts_OLD_20261230T0320Z.sql if that is available. Both
-- directions change what the sheet counts, so a rollback is a decision and not a routine undo.

CREATE OR REPLACE FUNCTION public.job_function_facet_counts(p_category text[] DEFAULT NULL::text[], p_section text[] DEFAULT NULL::text[])
 RETURNS TABLE(category text, section text, pill text, jobs bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET statement_timeout TO '150s'
AS $function$
  SELECT t.category,
         t.section,
         t.pill,
         count(*)::bigint AS jobs
  FROM public.job_function_tags t
  WHERE t.rank = 1
    AND (p_category IS NULL OR t.category = ANY (p_category))
    AND (p_section  IS NULL OR t.section  = ANY (p_section))
    AND EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = t.job_id AND j.is_active)
  GROUP BY 1, 2, 3
  UNION ALL
  SELECT NULL::text, NULL::text, NULL::text, count(*)::bigint
  FROM public.jobs j
  WHERE j.is_active
    AND j.job_function_category IS NULL
    AND p_category IS NULL
    AND p_section IS NULL;
$function$;

REVOKE ALL ON FUNCTION public.job_function_facet_counts(text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_facet_counts(text[], text[]) TO service_role;

COMMENT ON FUNCTION public.job_function_facet_counts(text[], text[]) IS
  'Facet counts for the job-function sheet. count(*) is exact because job_function_tags is keyed (job_id, rank) and only rank 1 is counted. The EXISTS asks whether the job is active without fetching the wide jobs row. statement_timeout 150s is declared here on purpose: production carries it and a sync must not drop it.';
