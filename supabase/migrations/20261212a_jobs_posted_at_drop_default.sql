-- =============================================================================
-- public.jobs.posted_at must not default to the crawl time.
--
-- The column was created with DEFAULT NOW() (20261001_ingestion_pipeline.sql:13), so
-- any write that omits it stamps the moment we crawled the board as the posting date.
-- Every feed orders by posted_at DESC NULLS LAST (src/lib/jobs/service.ts:1186 and its
-- siblings), so a back-catalogue row that never had a source date sorts at the top of
-- the list as if it had been published today. That is the defect: first_seen_at already
-- records when we first saw a row (its own DEFAULT now(), and it is what the card's
-- arrival age shows), and posted_at must mean only what the source said about posting.
--
-- Dropping the default separates the two facts at the column level: a writer that does
-- not know the posting date can only leave it unknown (NULL), never "today".
--
-- What this changes, and for whom:
--   * The TS writers already send posted_at explicitly - ingest.ts:1691
--     (posted_at: normalizeDate(j.posted_at), null when the source gives none) and
--     board-ingest.ts:1400 (posted_at: j.posted_at || null) - so nothing changes for them.
--   * A writer that omits the key now stores NULL instead of today. That is the point.
--   * Rows already stamped keep their wrong date until they are repaired; see below.
--
-- MEASUREMENT (read-only; run before applying, then again after a full crawl cycle):
--
--   -- Rows whose posted_at is the crawl time: stamped by the default, not by a source.
--   SELECT count(*) AS rows_stamped_by_default,
--          count(DISTINCT source_id) AS boards,
--          min(posted_at) AS oldest, max(posted_at) AS newest
--   FROM public.jobs
--   WHERE posted_at IS NOT NULL
--     AND first_seen_at IS NOT NULL
--     AND abs(extract(epoch FROM (posted_at - first_seen_at))) < 5;
--
--   -- Those are exactly the rows whose feed position changes: each one currently sits
--   -- above every genuinely dated row of its board. Per board, so the effect on a feed
--   -- page can be read directly:
--   SELECT source_id, count(*) AS stamped_rows
--   FROM public.jobs
--   WHERE posted_at IS NOT NULL AND first_seen_at IS NOT NULL
--     AND abs(extract(epoch FROM (posted_at - first_seen_at))) < 5
--   GROUP BY source_id ORDER BY stamped_rows DESC LIMIT 50;
--
-- REPAIR (destructive, owner's call - NOT run by this migration): for the rows the
-- measurement finds, posted_at can only be cleared where the source still has no date:
--   -- UPDATE public.jobs SET posted_at = NULL
--   -- WHERE posted_at IS NOT NULL AND first_seen_at IS NOT NULL
--   --   AND abs(extract(epoch FROM (posted_at - first_seen_at))) < 5;
-- Clearing a date that a source did supply would lose real information, so this is
-- deliberately left to the owner rather than applied here.
--
-- ROLLBACK: ALTER TABLE public.jobs ALTER COLUMN posted_at SET DEFAULT NOW();
--   (Restoring the default restores the defect for every writer that omits the key.)
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '3s';

ALTER TABLE public.jobs ALTER COLUMN posted_at DROP DEFAULT;

COMMIT;
