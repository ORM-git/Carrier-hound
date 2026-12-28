-- backfill-category-source-legacy.sql
--
-- Stamp provenance on the rows that carry a category and no `category_source`. 28 Dec 2026.
--
-- The hole is 119,754 rows with a value and no `category_source`, plus 1,130 with no category at all - 13.5% of the
-- 888,109 rows that carry a category. It is a provenance gap, not a classification gap: reclassifying the 119,754 from
-- the title alone was measured at 25% different on the 60 most recent (about 30,000 live rows) with the classifier
-- running tag-blind, which is not an improvement on an adapter that had a department. So this changes no category
-- value. It writes the one column that is lying about where the value came from.
--
-- `legacy` and not `rules`: `rules` means the ingest classifier decided this value and recorded itself doing so. These
-- values were decided by the eleven-slug cascade that wrote the column without a stamp, or by a hand-applied reclass.
-- Stamping them `rules` would be the same false claim in a new place. `legacy` says exactly what is known: the value
-- is there, and nothing recorded who put it there.
--
-- Run order: pre-check, the update in batches, then the verify. Every statement is safe to re-run; the update is
-- guarded on `category_source IS NULL`, so a second pass finds nothing and touches nothing.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. PRE-CHECK (read only). Measured 28 Dec 2026, 19:03 IST:
--    rows_total 889,274 | category_null 1,130 | source_null 120,884 | source_set 768,390
--    both_null 1,130 | to_stamp 119,754 | already_stamped_legacy 0
--
--    The arithmetic that makes this a baseline rather than four numbers: source_null = both_null + to_stamp, and
--    source_set = rows_total - source_null. Both held exactly at the reading above. If they do not hold when this is
--    run, stop - the difference is the bug, not the data.
--
--    `already_stamped_legacy` counts rows this backfill has already stamped, NOT rows with any source. An earlier
--    version of this query called it `already_stamped`, which read as "rows with a source" and made the baseline look
--    like it did not add up. The column name is the fix.
--
--    Read these immediately before the batches: the table grows while this runs (rows_total moved 2 and to_stamp
--    moved 1 in the twenty minutes before this reading), which is why the verify compares the distribution rather
--    than the exact counts.
-- ---------------------------------------------------------------------------------------------------------------
SELECT
  count(*)                                                                  AS rows_total,
  count(*) FILTER (WHERE category IS NULL)                                  AS category_null,
  count(*) FILTER (WHERE category_source IS NULL)                           AS source_null,
  count(*) FILTER (WHERE category_source IS NOT NULL)                       AS source_set,
  count(*) FILTER (WHERE category IS NULL AND category_source IS NULL)      AS both_null,
  count(*) FILTER (WHERE category IS NOT NULL AND category_source IS NULL)  AS to_stamp,
  count(*) FILTER (WHERE category_source = 'legacy')                        AS already_stamped_legacy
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
--    One statement over 119,754 rows would hold row locks for its whole duration across a table with seven indexes on
--    this row shape. Each execution below is its own transaction when run on its own, so the locks are short and the
--    run can be stopped between batches. Repeat until it reports 0: on 119,754 rows that is 12 executions.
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
