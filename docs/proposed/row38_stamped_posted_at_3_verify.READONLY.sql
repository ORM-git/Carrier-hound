-- Row 38 historical repair, step 3 (verify, READ-ONLY). Run after step 2. No data is changed.

-- 3a) Expect 0 rows left matching the stamp heuristic.
SELECT count(*) AS stamped_remaining
FROM public.jobs
WHERE posted_at IS NOT NULL
  AND first_seen_at IS NOT NULL
  AND abs(extract(epoch FROM (posted_at - first_seen_at))) <= 5;

-- 3b) Expect the backup row count to equal step 1a's count from before the repair.
SELECT count(*) AS backed_up_rows FROM public.r38_posted_at_repair_backup;

-- 3c) Spot check: 10 repaired rows now show posted_at IS NULL with their backup intact.
SELECT j.id, j.posted_at AS now_posted_at, b.posted_at AS backed_up_posted_at
FROM public.jobs j
JOIN public.r38_posted_at_repair_backup b ON b.id = j.id
LIMIT 10;
