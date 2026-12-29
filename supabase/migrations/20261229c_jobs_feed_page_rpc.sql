-- 20261229c_jobs_feed_page_rpc.sql
--
-- A feed page that can seek (29 Dec 2026). STAGED: apply before the route switches to it.
--
-- The cost this removes, measured on a synthetic corpus of 728,445 active rows (35% undated) built to the card's shape:
--
--   the route's keyset as it is written today            32.2 ms   Index Only Scan + Join Filter, 86,154 rows removed
--   the same keyset split into arms but kept as an OR   106.7 ms   still a Join Filter, 350,001 rows removed
--   the arms with a row comparison                       0.21 ms   Index Cond ROW(posted_at, id) < ROW(anchor)
--
-- The cause is the predicate, not the LIMIT: `posted_at < anchor OR (posted_at = anchor AND id < anchor) OR
-- posted_at IS NULL` cannot be an index condition, so the scan starts at the top of the order index every time and
-- discards everything the keyset rejects. On the production corpus that is 564,779 of 728,445 rows walked to return 24.
--
-- Why a function rather than a filter: PostgREST has no row-comparison operator, and the row comparison is the only
-- form that seeks. The facet functions in this repo already take their page and their anchor as arguments; this is the
-- same shape applied to the feed's own order.
--
-- Order, exactly the feed's: `verified DESC, posted_at DESC NULLS LAST, id DESC`. `verified DESC` puts NULL first,
-- then true, then false; each value is one arm, and inside an arm the dated rows come before the undated ones.
--
-- Keyset, branch for branch against the route's own predicate:
--   * the anchor's verified value is not this arm's  -> the whole arm qualifies (every row in it sorts after the
--     anchor);
--   * same value, anchor is dated (t is not null)    -> dated rows before the anchor (row comparison), plus every
--     undated row in the arm (they sort after the dated ones);
--   * same value, anchor is undated (t is null)      -> undated rows with a smaller id, and nothing dated.
--
-- Additive only: CREATE OR REPLACE FUNCTION, no table change, no index, no destructive statement. If the undated arm
-- needs an index of its own, that is a separate migration with its own numbers.
--
-- ROLLBACK (manual, in the SQL editor):
--   DROP FUNCTION IF EXISTS public.jobs_feed_page(integer, boolean, timestamptz, uuid, boolean);

CREATE OR REPLACE FUNCTION public.jobs_feed_page(
  p_limit           integer     DEFAULT 26,
  p_after_verified  boolean     DEFAULT NULL,
  p_after_posted_at timestamptz DEFAULT NULL,
  p_after_id        uuid        DEFAULT NULL,
  p_has_after       boolean     DEFAULT false
) RETURNS SETOF public.jobs
LANGUAGE sql
STABLE
SET search_path TO ''
AS $$
  WITH anchor AS (
    SELECT p_after_verified AS v, p_after_posted_at AS t, p_after_id AS i, p_has_after AS has
  ),
  page AS (
    -- verified IS NULL: first under `verified DESC`. Nothing precedes it, so this arm qualifies only when the anchor
    -- is in this arm or when there is no anchor.
    (SELECT j.* FROM public.jobs j, anchor a
      WHERE j.status = 'active' AND j.verified IS NULL AND j.posted_at IS NOT NULL
        AND (NOT a.has OR (a.v IS NULL AND (a.t IS NOT NULL AND (j.posted_at, j.id) < (a.t, a.i))))
      ORDER BY j.posted_at DESC, j.id DESC LIMIT p_limit)
    UNION ALL
    (SELECT j.* FROM public.jobs j, anchor a
      WHERE j.status = 'active' AND j.verified IS NULL AND j.posted_at IS NULL
        AND (NOT a.has OR (a.v IS NULL AND (a.t IS NOT NULL OR (a.t IS NULL AND j.id < a.i))))
      ORDER BY j.id DESC LIMIT p_limit)
    UNION ALL
    -- verified IS TRUE: follows NULL, so an anchor in NULL leaves this whole arm.
    (SELECT j.* FROM public.jobs j, anchor a
      WHERE j.status = 'active' AND j.verified IS TRUE AND j.posted_at IS NOT NULL
        AND (NOT a.has OR a.v IS NULL OR (a.v IS TRUE AND (a.t IS NOT NULL AND (j.posted_at, j.id) < (a.t, a.i))))
      ORDER BY j.posted_at DESC, j.id DESC LIMIT p_limit)
    UNION ALL
    (SELECT j.* FROM public.jobs j, anchor a
      WHERE j.status = 'active' AND j.verified IS TRUE AND j.posted_at IS NULL
        AND (NOT a.has OR a.v IS NULL OR (a.v IS TRUE AND (a.t IS NOT NULL OR (a.t IS NULL AND j.id < a.i))))
      ORDER BY j.id DESC LIMIT p_limit)
    UNION ALL
    -- verified IS FALSE: last under `verified DESC`, so it follows both NULL and true.
    (SELECT j.* FROM public.jobs j, anchor a
      WHERE j.status = 'active' AND j.verified IS FALSE AND j.posted_at IS NOT NULL
        AND (NOT a.has OR a.v IS NULL OR a.v IS TRUE OR (a.v IS FALSE AND (a.t IS NOT NULL AND (j.posted_at, j.id) < (a.t, a.i))))
      ORDER BY j.posted_at DESC, j.id DESC LIMIT p_limit)
    UNION ALL
    (SELECT j.* FROM public.jobs j, anchor a
      WHERE j.status = 'active' AND j.verified IS FALSE AND j.posted_at IS NULL
        AND (NOT a.has OR a.v IS NULL OR a.v IS TRUE OR (a.v IS FALSE AND (a.t IS NOT NULL OR (a.t IS NULL AND j.id < a.i))))
      ORDER BY j.id DESC LIMIT p_limit)
  )
  SELECT * FROM page
  ORDER BY verified DESC, posted_at DESC NULLS LAST, id DESC
  LIMIT p_limit;
$$;

-- Who may call it: service_role only. The feed page is read server-side by the route with the service role, so nothing
-- legitimate calls this with a browser token - and a function that returns a page of job rows is exactly what should
-- not be reachable through PostgREST with an anon key. If the route ever needs it under a user token, that is a
-- deliberate change with its own reasoning, not something left open here because it might be wanted.
REVOKE ALL ON FUNCTION public.jobs_feed_page(integer, boolean, timestamptz, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_feed_page(integer, boolean, timestamptz, uuid, boolean) TO service_role;

COMMENT ON FUNCTION public.jobs_feed_page(integer, boolean, timestamptz, uuid, boolean) IS
  'One feed page in the feed''s own order (verified DESC, posted_at DESC NULLS LAST, id DESC), seekable at the anchor. '
  'Replaces the OR-keyset that could not be an index condition; see 20261229c.';
