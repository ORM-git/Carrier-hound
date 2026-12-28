# The `jobs.category` provenance hole

Measured 28 Dec 2026, 15:30 IST. This page exists because the size of this hole was quoted wrong for a day, and the
reason it was wrong is worth keeping: a single count cannot tell "still filling" from "static but queued".

## What is in the column now

```sql
select count(*) from public.jobs where category is not null and category_source is null;  -- 119,756
select count(*) from public.jobs where category_source = 'rules';                         -- 768,353
```

119,756 of the 888,109 rows that carry a category have no provenance: **13.5%**.

Earlier the same hole was described as "about 47,000 corpus-wide this month", from a 10% sample read against a month.
The sample was not the problem; the denominator was. 119,756 is the number.

## Why it stopped growing on 26 Dec

Rows created per day with a category and no `category_source`, and how many of those have no category at all:

| day | unstamped | of which category is NULL |
| --- | --- | --- |
| 28 Dec | 204 | 204 |
| 27 Dec | 566 | 566 |
| 26 Dec | 554 | 360 |
| 25 Dec | 762 | 0 |
| 24 Dec | 943 | 0 |
| 23 Dec | 1,311 | 0 |
| 22 Dec | 1,545 | 0 |
| 21 Dec | 1,135 | 0 |
| 20 Dec | 604 | 0 |
| 19 Dec | 885 | 0 |

Before 26 Dec every row arrived with a category and no provenance. From 27 Dec every row arrives with no category at
all. 26 Dec is the switch: `384c1e7a4` took the column away from the Python writer, and `7c38b0549` gave the Python
fire its own classifier for the rows it inserts (`scripts/classify-run-rows.ts` over `fillCategoriesForRun`, run from
`python-ingest.yml` with `--since run_started_at`).

So the 119,756 are legacy rows. The daily series is what separates "the hole is still filling" from "the hole is static
and new rows are queued behind it" - from a single count the two look identical, and the first reading is the one that
was reported and believed.

## How it drains

The repair pass (`fillMissingCategories` in `scripts/utils/categoryFill.ts`, called from `scripts/ingest.ts`) reads the
oldest unclassified rows across both populations, 1,000 a run, and writes with `category_source = 'rules'` under a
guard that only touches rows with no provenance.

- `ingest.yml` fires `17 0-23/2`: **12 runs a day**.
- 1,000 rows a run is **12,000 rows a day**, so 119,756 clears in **about ten days**.
- The ceiling is statements, not time: a 1,000-row batch is about twenty statements at 200 ids each. The per-row loop
  it replaced measured 299 seconds for 1,000 rows (run 51940054330, 26 Dec) at roughly 0.30 s a row, every one a round
  trip. Grouping removed that, so 240 statements a day across the seven indexes this column carries is the real load.

New rows do not wait in that queue: the per-run fill is scoped by `created_at >=` the run's start, so a row written in
a fire is classified in that fire, and the repair pass stays behind it as a safety net rather than the mechanism.

## What is not covered

Rows written between 22 and 23 Dec carry values the old cascade could not produce (`legal`, `logistics`,
`program-management`) and no stamp. Their shape matches the CSV that `scripts/reclassify-from-export.ts` emits, which is
applied by hand in SQL and, until the change that adds it, wrote no `category_source`. That CSV now carries
`rules:reclass`, so a re-derived batch and an ingest classification are distinguishable from here on.
