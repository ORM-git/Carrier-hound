-- Live jobs whose posting date is later than the day we first saw them, by source. Read-only (row 281).
-- A live job is is_active AND status = 'active'. A day is a UTC day.
-- Run it before and after scripts/backfill-posted-at-after-first-seen.ts. It reads every live row, so allow it some minutes.
--
-- posted_after_first_seen  the bug. The pass mark is 0.
-- days_late_median, _max   how far the date is wrong today
-- over_45_days             of those, jobs first seen more than 45 days ago: cleanup's age rule can end them once the date is right
-- no_posting_date          exception 1: the source states no date. The feed puts these last
-- edit_time_as_date        exception 2: comeet rows stored before the fix. The date is the last edit, so the job is older than it says
WITH live AS (
  SELECT source, posted_at, first_seen_at,
         (posted_at AT TIME ZONE 'UTC')::date - (first_seen_at AT TIME ZONE 'UTC')::date AS days_late
  FROM public.jobs
  WHERE is_active AND status = 'active'
)
SELECT CASE WHEN GROUPING(source) = 1 THEN 'ALL' ELSE COALESCE(source, '(no source)') END AS source,
       count(*) AS live_jobs,
       count(*) FILTER (WHERE days_late > 0) AS posted_after_first_seen,
       percentile_disc(0.5) WITHIN GROUP (ORDER BY days_late) FILTER (WHERE days_late > 0) AS days_late_median,
       max(days_late) FILTER (WHERE days_late > 0) AS days_late_max,
       count(*) FILTER (WHERE days_late > 0 AND first_seen_at < now() - interval '45 days') AS over_45_days,
       count(*) FILTER (WHERE posted_at IS NULL) AS no_posting_date,
       count(*) FILTER (WHERE posted_at IS NOT NULL AND source = 'comeet') AS edit_time_as_date
FROM live
GROUP BY GROUPING SETS ((), (source))
ORDER BY GROUPING(source) DESC, posted_after_first_seen DESC, live_jobs DESC;
