-- backfill-category-source-legacy.sql
--
-- Stamp provenance on the rows that carry a category and no `category_source`. 28 Dec 2026.
--
-- The hole is 119,756 rows, 13.5% of the 888,109 that carry a category. It is a provenance gap, not a classification
-- gap: 119,755 of them already hold a category, and 1,130 hold nothing. Reclassifying those 119,755 from the title
-- alone was measured at 25% different on the 60 most recent (about 30,000 live rows) with the classifier running
-- tag-blind, which is not an improvement on an adapter that had a department. So this changes no category value. It
-- writes the one column that is lying about where the value came from.
--
-- `legacy` and not `rules`: `rules` means the ingest classifier decided this value and recorded itself doing so. These
-- values were decided by the eleven-slug cascade that wrote the column without a stamp, or by a hand-applied reclass.
-- Stamping them `rules` would be the same false claim in a new place. `legacy` says exactly what is known: the value
-- is there, and nothing recorded who put it there.
--
-- Run order: pre-check, the update in batches, then the verify. Every statement is safe to re-run; the update is
-- guarded on `category_source IS NULL`, so a second pass finds nothing and touches nothing.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. PRE-CHECK (read only). Expect: to_stamp = 119,755 and nulls_untouched = 1,130 (measured 28 Dec 2026, 19:02 IST).
--    If to_stamp is 0 the backfill has already run. If nulls is large, the repair pass has not caught up yet - that is
--    a separate matter and does not block this stamp, because the WHERE excludes rows with no category.
-- ---------------------------------------------------------------------------------------------------------------
SELECT
  count(*) FILTER (WHERE category_source IS NULL AND category IS NOT NULL) AS to_stamp,
  count(*) FILTER (WHERE category_source IS NULL AND category IS NULL)     AS nulls_untouched,
  count(*) FILTER (WHERE category_source = 'legacy')                       AS already_stamped,
  count(*)                                                                 AS rows_total
FROM public.jobs;

-- The value distribution before, so the verify can be compared against a real reading rather than a memory of one.
SELECT category, count(*) AS n
FROM public.jobs
WHERE category_source IS NULL AND category IS NOT NULL
GROUP BY 1
ORDER BY 2 DESC;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. THE STAMP, in batches of 10,000 by ctid.
--
--    One statement over 119,755 rows would hold row locks for its whole duration across a table with seven indexes on
--    this row shape. Each execution below is its own transaction when run on its own, so the locks are short and the
--    run can be stopped between batches. Repeat until it reports 0: on 119,755 rows that is 12 executions.
--
--    `ctid` and not `id`: the predicate has no index, and a ctid batch is a heap-order slice - the same rows the scan
--    would visit, without a sort. An updated row gets a new ctid, so each batch shrinks the remaining set and the
--    loop terminates.
-- ---------------------------------------------------------------------------------------------------------------
WITH batch AS (
  SELECT ctid
  FROM public.jobs
  WHERE category_source IS NULL AND category IS NOT NULL
  LIMIT 10000
)
UPDATE public.jobs j
SET category_source = 'legacy'
FROM batch b
WHERE j.ctid = b.ctid
RETURNING 1;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. VERIFY (read only).
--    3a. Every row that had a value and no stamp now has a stamp; nothing with a null category was touched.
--    3b. The category distribution is identical to the pre-check's second query. This is the half that proves no
--        value moved: the statement only sets `category_source`, and this is the reading that would catch it if it
--        did not.
--    3c. No row carries `legacy` and a null category.
-- ---------------------------------------------------------------------------------------------------------------
SELECT
  count(*) FILTER (WHERE category_source IS NULL AND category IS NOT NULL) AS remaining_unstamped,
  count(*) FILTER (WHERE category_source = 'legacy')                       AS stamped,
  count(*) FILTER (WHERE category_source = 'legacy' AND category IS NULL)  AS stamped_without_value
FROM public.jobs;

SELECT category, count(*) AS n
FROM public.jobs
WHERE category_source = 'legacy'
GROUP BY 1
ORDER BY 2 DESC;

-- ---------------------------------------------------------------------------------------------------------------
-- ROLLBACK (run manually; it restores the previous state exactly, because the previous state was NULL for every row
-- this stamped - the guard only ever matched rows whose `category_source` was NULL).
--   UPDATE public.jobs SET category_source = NULL WHERE category_source = 'legacy';
--   NOTE: if any other change stamps `legacy` on a row later, this rollback takes that stamp too. Run it only while
--   `legacy` means this backfill and nothing else.
-- ---------------------------------------------------------------------------------------------------------------
