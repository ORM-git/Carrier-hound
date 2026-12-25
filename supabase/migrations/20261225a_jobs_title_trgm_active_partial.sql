-- 20261225a_jobs_title_trgm_active_partial.sql
-- Applied 2026-12-25 by instinct-agent through the Supabase Management API as a
-- single statement, outside any transaction block, because
-- CREATE INDEX CONCURRENTLY cannot run inside one. The schema_migrations row
-- was written by hand for that reason; this file does not insert its own row.
--
-- Purpose: give the live-feed job search a trigram path that stands alone.
-- Measured before this index, with enable_indexscan/seqscan off:
--   Bitmap Index Scan on idx_jobs_title_trgm (52.8 ms, 15,568 rows)
--   AND Bitmap Index Scan on idx_jobs_active_created_at (1,250.7 ms, 794,234 rows)
--   Bitmap Heap Scan 13,776 blocks, 13,537 rows; total 2,419.875 ms.
-- Measured after, same query and settings: 205.824 ms, the new index alone,
-- 13,539 rows, 1 row removed by recheck.
--
-- Additive only. Nothing is dropped. idx_jobs_title_trgm (157 MB, full) stays,
-- because it still serves queries that are not filtered to the live feed.

create index concurrently if not exists idx_jobs_title_trgm_active
  on public.jobs using gin (title gin_trgm_ops)
  where is_active and status = 'active';
