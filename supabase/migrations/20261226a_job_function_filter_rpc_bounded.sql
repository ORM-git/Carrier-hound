-- 20261226a_job_function_filter_rpc_bounded.sql
--
-- The job-function relation carries its own ORDER BY and LIMIT (26 Dec 2026).
--
-- The defect: `jobs_matching_job_function_filter` returns `SETOF public.jobs` with `SELECT j.*`, no ORDER BY and no
-- LIMIT, and `SET search_path TO ''` keeps Postgres from inlining it - so the ORDER BY and LIMIT/RANGE the search
-- route applies to the RPC's result are evaluated on the function's WHOLE output. A pill-only pick materialised
-- every matching row, body included, sorted it, and returned 26. Measured live on build 9b4f5c9af45c:
--   jobFunctionPill=Backend Engineer   page 1  2.970s wall, db 2,540ms
--   jobFunctionPill=Backend Engineer   page 2  3.994s wall, db 3,651ms
--   jobFunctionSection=Backend Engineering      0.660s wall, db   304ms   (the direct-predicate path)
-- 8.4x for the same 26 rows, and the section pick is the same filter done the cheap way.
--
-- What this changes: the function takes the page it is asked for and the keyset anchor it is asked to continue from,
-- orders `posted_at DESC NULLS LAST, id DESC` (the feed's own order), and stops after the page. With that inside the
-- function the planner can walk jobs_active_posted_at_id_idx and stop once it has the page instead of materialising
-- and sorting the matching set.
--
-- The keyset predicate is the date-order branch of `keysetAfterFilter` (src/lib/pagination/cursor.ts:157-160), branch
-- for branch, and nothing else: a null anchor posted_at means only the null-posted_at rows after that id qualify, and a
-- non-null anchor admits nulls (they sort last), earlier timestamps, and the same timestamp with a smaller id. The
-- verified-first order is deliberately NOT here - its three-branch keyset stays in the route, which keeps the
-- unbounded call for that shape rather than growing a second implementation of the rule.
--
-- Deployment order: apply this migration BEFORE deploying the route change. The old three-argument call still
-- resolves against this signature (every new argument has a default), so an old deployment against a new database is
-- safe; a new deployment against an old database is not, and the route's existing missing-function branch would answer
-- the sheet with "not deployed".
--
-- ROLLBACK (manual, in the SQL editor):
--   DROP FUNCTION IF EXISTS public.jobs_matching_job_function_filter(text[], text[], text[], integer, integer, boolean, timestamptz, uuid);
--   and recreate the three-argument form from 20261220c_job_function_filter_rpc.sql.

DROP FUNCTION IF EXISTS public.jobs_matching_job_function_filter(text[], text[], text[]);

CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_filter(
  p_category        text[]      DEFAULT NULL,
  p_section         text[]      DEFAULT NULL,
  p_pill            text[]      DEFAULT NULL,
  p_limit           integer     DEFAULT NULL,
  p_offset          integer     DEFAULT 0,
  p_after_set       boolean     DEFAULT false,
  p_after_posted_at timestamptz DEFAULT NULL,
  p_after_id        uuid        DEFAULT NULL
)
RETURNS SETOF public.jobs
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT j.*
  FROM public.jobs j
  WHERE j.is_active
    AND (p_category IS NULL OR j.job_function_category = ANY (p_category))
    AND (p_section  IS NULL OR j.job_function_section  = ANY (p_section))
    AND (
      p_pill IS NULL
      OR EXISTS (
        SELECT 1
        FROM public.job_function_pill_map p
        WHERE p.title_key = lower(btrim(j.title))
          AND p.pill = ANY (p_pill)
          AND p.category = j.job_function_category
      )
    )
    -- The date-order keyset, and nothing else (see the header): rows strictly after the anchor in
    -- `posted_at DESC NULLS LAST, id DESC` order.
    AND (
      NOT p_after_set
      OR (
        CASE
          WHEN p_after_posted_at IS NULL
            THEN j.posted_at IS NULL AND j.id < p_after_id
          ELSE j.posted_at IS NULL
            OR j.posted_at < p_after_posted_at
            OR (j.posted_at = p_after_posted_at AND j.id < p_after_id)
        END
      )
    )
  ORDER BY j.posted_at DESC NULLS LAST, j.id DESC
  LIMIT COALESCE(p_limit, 2147483647)
  OFFSET GREATEST(COALESCE(p_offset, 0), 0);
$function$;

COMMENT ON FUNCTION public.jobs_matching_job_function_filter(text[], text[], text[], integer, integer, boolean, timestamptz, uuid) IS
  'Feed relation for the job function filter, bounded. Pill matching joins job_function_pill_map on lower(btrim(title)) and disambiguates on the job''s own job_function_category. Ordered posted_at DESC NULLS LAST, id DESC and limited to the page, so the planner stops at the page instead of materialising the matching set (26 Dec 2026).';

REVOKE ALL ON FUNCTION public.jobs_matching_job_function_filter(text[], text[], text[], integer, integer, boolean, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_matching_job_function_filter(text[], text[], text[], integer, integer, boolean, timestamptz, uuid) TO service_role;
