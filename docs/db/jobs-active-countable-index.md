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
