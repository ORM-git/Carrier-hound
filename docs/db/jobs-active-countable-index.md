# A narrow index for the exact count over the active corpus

Status: proposal. The migration is `supabase/migrations/20261212a_jobs_active_countable_idx.sql`. **Not applied, and it does not ship until the shared count cache is live** (#1703): the cache takes the count off the request path, and this index is what makes the warm job cheap.

## What the count costs today

The globe drawer's number is `count(*)` over the active corpus. With the base predicate alone (no city filter), production on 2026-12-11:

```
Finalize Aggregate  (actual time=2835.671..2861.473 rows=1 loops=1)
  Buffers: shared hit=490798 read=6376
  ->  Parallel Index Only Scan using jobs_active_country_type_posted_idx on jobs
        (actual time=0.569..2796.466 rows=317012 loops=2)
        Heap Fetches: 59168
```

490,798 buffers to count 634,022 rows. The index is 54 MB with 744-byte entries, and the count needs none of those values.

## The shape that fits

Same session, same row count, same visibility map, on the closest existing index of the same shape (`idx_jobs_active_role_category`, one column, `WHERE is_active`):

```
Finalize Aggregate  (actual time=707.297..729.190 rows=1 loops=1)
  Buffers: shared hit=31382 read=1330
  ->  Parallel Index Only Scan using idx_jobs_active_role_category on jobs
        (actual time=0.964..670.464 rows=317504 loops=2)
        Heap Fetches: 66785
```

31,382 buffers and 707 ms against 490,798 and 2,835 ms. 15.6x fewer buffers, 4.0x less time. Heap fetches stay high in both because the visibility map is behind, so this index buys fewer pages, not zero heap reads.

## Why the predicate keeps `is_active` (QA review)

QA objected that the count query goes through `jobs_public` and only adds `status = 'active'`, so it would not imply a predicate containing `is_active`. That is right about the view it tested: **20261203a** defines `WHERE is_active = true OR status = 'active'`, a disjunction that proves nothing. It is the stale repository definition that 20261206b replaces. The definition production runs is `WHERE jobs.is_active = true`, and through it the count query does imply the predicate.

Reproduced on Postgres (PGlite), 200,000 rows, 5,000 where `is_active = true AND status <> 'active'` and 5,000 where the reverse, both view definitions verbatim, `enable_seqscan = off`:

| View | Count query as the route sends it | With `is_active = true` added |
| --- | --- | --- |
| 20261206b (production) | **Index Only Scan using this index** | Index Only Scan using this index |
| 20261203a (stale) | Seq Scan | Index Only Scan using this index |

The counts do not change with the shape of the index: view 20261203a returns 195,000 and view 20261206b returns 190,000 for the same statement, the 5,000 difference being the rows where `is_active = false AND status = 'active'` that the OR view includes and the production view does not.

The alternative shape, dropping `is_active` from the predicate, is chosen on both views, but on the production view it becomes an `Index Scan` that reads `is_active` from the heap for every matching row (190,000 heap fetches in the fixture, against zero for the index-only scan above). On production that is 634,955 rows. It buys nothing in size either: measured 2026-12-11, rows with `status = 'active' AND NOT is_active` number **0**. So the predicate keeps `is_active`, and the count query is left alone: adding `is_active` to it would make the number depend on which view is deployed, which is a correctness decision and not this PR's.

One correction to the measurements below: the 2,835 ms before-plan and the 707 ms proxy were run on `public.jobs` with the predicate written out, which is the form the index serves, but it is not the statement the route sends. The route's statement through `jobs_public` plans as `Index Only Scan using jobs_active_country_type_posted_idx` with 488,220 buffers, which is the number to compare against.

## The proposal

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_active_countable_idx
  ON public.jobs USING btree (source_type)
  WHERE ((is_active = true) AND (status = 'active'::text)
     AND ((source_type IS NULL) OR (source_type <> 'jobspy'::text)));
```

- Columns named from the plan: the plan's filter reads `source_type` and nothing else, so `source_type` is the column. Not the WHERE clause as written.
- Predicate is the base predicate the count and the feed share, so the index is only as wide as the corpus it describes.
- `CONCURRENTLY`, in a file with no `BEGIN`/`COMMIT`: a plain build holds a write lock and production takes about 16 inserts a minute.
- No drops anywhere in this change.

## What to capture when it is applied

1. `indisvalid` from `pg_index` (a failed concurrent build leaves an invalid index, which is maintained on every write and used by nothing).
2. `EXPLAIN (ANALYZE, BUFFERS)` of the base count: expect `Index Only Scan using jobs_active_countable_idx` and buffers in the low tens of thousands.
3. One drawer count for a real city, before and after, to confirm the number did not change.

## What this does not fix

The city filter. `location ILIKE '%city%'` cannot use a btree. `idx_jobs_location_trgm` exists (72 MB GIN, 2,220 scans), but through `jobs_public` the predicate is a `CASE` expression over the masked column, and a `CASE` cannot be served by the trigram index, so the drawer's count scans every active row. Measured on `jobs` directly, where the trigram index does apply, the same London count took 3,862 ms via `Bitmap Index Scan on idx_jobs_location_trgm` with 17,461 heap blocks: the bitmap heap scan gives back most of what the index saves. The cache is the answer for city counts; an index is not.
