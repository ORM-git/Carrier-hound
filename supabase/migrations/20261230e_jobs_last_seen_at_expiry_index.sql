-- ============================================================================
-- Migration: 20261228c_jobs_last_seen_at_expiry_index.sql
-- Purpose:   Give the expiry candidate read a way to reach its candidate set without walking the active corpus.
--
--            The read is public.job_expiry_candidates (20261223a, reordered by 20261223d):
--
--              where is_active = true
--                and (expires_at < now or last_seen_at < unseen or (posted_at < cutoff and posted_at >= floor))
--                and not exists (board read in the last 7 days)
--              order by last_seen_at asc nulls first, id asc
--              limit n
--
--            Measured 28 Dec 2026 with EXPLAIN (ANALYZE, BUFFERS) at p_limit 1000:
--
--              * 16,148 ms total. 98.5% of it is a Parallel Index Scan on jobs_verified_status_idx with the index
--                condition is_active = true: 174,035 rows per worker, 192,714 removed by filter. The read touches
--                348,076 active rows to return 1,000.
--              * The Sort is 12 ms. Sorting was never the cost, which is why an index chosen to remove the sort would
--                have looked right in the plan and changed nothing on the clock.
--              * The candidate union is 348,076 active rows; after the board-seen shield it is 53,291. So the read
--                touches 348 rows to return one.
--
--            What this index does: it is the read's own ORDER BY, on the column the predicate's selective arm uses, so
--            the plan becomes an ordered walk that stops when the LIMIT is full instead of a full active-corpus scan.
--            Measured in that order, the first 1,000 rows yield 585 unshielded candidates and the first 2,000 yield
--            1,580, so a 1,000-row page fills somewhere between row 1,000 and row 2,000: about 1.7 rows read per row
--            returned, against 348 today. The shield does not degrade the walk enough to need a different shape.
--
--            What was considered and rejected: three partial btrees (expires_at, last_seen_at, posted_at), each
--            WHERE is_active, so the OR becomes a BitmapOr of three range scans. It would work, and it is the textbook
--            answer for a parameterised OR, but it is the wrong shape for a read that pages: a BitmapOr builds the whole
--            bitmap before it can sort and apply the LIMIT, so every page pays for all 53,291 rows and a ten-page run
--            pays ten times. The ordered walk stops when the page is full and continues from a cursor, so paging adds
--            only the rows a page needs.
--
--            Two facts from the same measurement, recorded because they outlive this file:
--              * The predicate is a stale-posting predicate in practice, not an expiry one. The posted_at arm is 84.2%
--                of the candidate union and the expires_at arm is 0.1%.
--              * There is no index on public.jobs.expires_at anywhere, which is a second reason the OR cannot become a
--                BitmapOr today. This file deliberately does not add one: the arm carries 0.1% of the candidates and
--                does not pay for its maintenance.
--
--            The drift this file does not fix: public.jobs_last_seen_at_idx, a plain btree on (last_seen_at), is
--            declared in 20261001_ingestion_pipeline.sql and listed as present in docs/db-index-constraint-inventory.md,
--            and production has no index on the column at all. Recreating that declared index would not help this read:
--            a plain ASC btree is NULLS LAST and cannot produce the function's ORDER BY, so the planner would not use it
--            for the order and the walk would not happen. The index below is the shape the read can use.
--
--            Write cost, with the number rather than an adjective: n_tup_upd 1,384,444 against n_tup_hot_upd 164,375
--            over the same window, so 11.87% of updates are HOT. This index can only break the HOT ones - the other 88%
--            are already non-HOT and pay index maintenance on every index on the table. Two of the three predicate
--            columns move on a crawl touch (last_seen_at, and expires_at as last fetch plus seven days), so this is one
--            more entry per touched row, on a table that already carries 27 indexes.
--
-- Status:    NOT APPLIED - the SQL lane applies it in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261228c_jobs_last_seen_at_expiry_index
--            CONCURRENTLY, so it must run outside a transaction block, as 20261225c did.
-- Rollback:  drop index concurrently if exists public.jobs_active_last_seen_at_id_idx;
--            -- The read returns to the is_active walk: correct, and 16 seconds per run.
-- ============================================================================

create index concurrently if not exists jobs_active_last_seen_at_id_idx
  on public.jobs (last_seen_at asc nulls first, id asc)
  where is_active;

comment on index public.jobs_active_last_seen_at_id_idx is
  'The expiry candidate read''s ORDER BY and its selective arm: an ordered walk that stops when the LIMIT is full. Measured 28 Dec 2026: the read touched 348,076 active rows to return 1,000 candidates before this index, and fills a 1,000-row page within about 1,700 rows with it. Partial on is_active because the read only ever wants active rows.';
