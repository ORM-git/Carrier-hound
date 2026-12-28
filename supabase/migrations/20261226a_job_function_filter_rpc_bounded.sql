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
    -- `status = 'active'` is what makes the ORDER BY below affordable, and it is what every table read on this route
    -- already applies. jobs_active_posted_at_id_idx is PARTIAL on (is_active AND status = 'active'), so without this
    -- predicate the planner cannot use it and the ordered read falls back to walking the whole is_active set in date
    -- order: measured in production 26 Dec, 2,530ms with the predicate absent against 181ms with it present, for the
    -- same 26 rows. It changes no rows today (is_active 732,780 = status='active' 732,780).
    AND j.status = 'active'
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

-- The exact total, read separately from the page (26 Dec 2026).
--
-- A bounded relation cannot answer a count: PostgREST counts the function's OUTPUT, which is now the page, so asking the
-- bounded call for a count would return 26. The count therefore has its own function, and it is cheap precisely because
-- it returns one number instead of 25,544 rows of width 2,533 bytes: measured in production 26 Dec, 22.8ms for this
-- predicate against 2,237ms counting over the row-returning function's output. The route keeps an exact total, which is
-- a reader-visible promise, and the page stops paying 2.5s for it.
CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_filter_count(
  p_category text[] DEFAULT NULL,
  p_section  text[] DEFAULT NULL,
  p_pill     text[] DEFAULT NULL
)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT count(*)
  FROM public.jobs j
  WHERE j.is_active
    AND j.status = 'active'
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
    );
$function$;

COMMENT ON FUNCTION public.jobs_matching_job_function_filter_count(text[], text[], text[]) IS
  'Exact total for the job function filter, as one number rather than a row set. Same predicate as jobs_matching_job_function_filter, including status = active, which is what lets both use jobs_active_posted_at_id_idx (26 Dec 2026).';

REVOKE ALL ON FUNCTION public.jobs_matching_job_function_filter_count(text[], text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_matching_job_function_filter_count(text[], text[], text[]) TO service_role;

