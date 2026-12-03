-- Row 38 historical repair, step 1 (diagnose, READ-ONLY). No data is changed.
-- Background: before the naive-date/UTC fixes, the TS ingest path stamped INGESTION TIME into
-- posted_at when a source date was missing or unparseable. Those rows are provably wrong only
-- when posted_at sits at ingestion time; a genuine same-instant source date is indistinguishable,
-- so this heuristic is an UPPER BOUND. Review the sample before approving step 2.

-- 1a) Upper-bound count: posted_at within 5 seconds of first_seen_at (the stamp wrote now()).
SELECT count(*) AS stamped_upper_bound
FROM public.jobs
WHERE posted_at IS NOT NULL
  AND first_seen_at IS NOT NULL
  AND abs(extract(epoch FROM (posted_at - first_seen_at))) <= 5;

-- 1b) The same, broken down by source (which pipeline stamped what).
SELECT source, count(*) AS stamped_upper_bound
FROM public.jobs
WHERE posted_at IS NOT NULL
  AND first_seen_at IS NOT NULL
  AND abs(extract(epoch FROM (posted_at - first_seen_at))) <= 5
GROUP BY source
ORDER BY 2 DESC
LIMIT 50;

-- 1c) Sample of 20 rows that step 2 would change (eyeball these: title, company, the two timestamps).
SELECT id, source, title, company, posted_at, first_seen_at
FROM public.jobs
WHERE posted_at IS NOT NULL
  AND first_seen_at IS NOT NULL
  AND abs(extract(epoch FROM (posted_at - first_seen_at))) <= 5
ORDER BY first_seen_at DESC
LIMIT 20;

-- 1d) Sanity: total rows with a posted_at at all (context for how big the repair is).
SELECT count(*) AS rows_with_posted_at FROM public.jobs WHERE posted_at IS NOT NULL;

-- 1e) Pre-check for step 2: posted_at must be nullable in prod (expect is_nullable = YES).
-- If it says NO, stop: step 2's NULLing cannot run and the repair needs a different value.
SELECT column_name, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'jobs' AND column_name = 'posted_at';
