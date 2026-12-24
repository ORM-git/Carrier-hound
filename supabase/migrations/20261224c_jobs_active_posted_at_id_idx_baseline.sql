-- jobs_active_posted_at_id_idx: write the feed's order index into the repo (24 Dec 2026)
--
-- Why this file exists: public.jobs_active_posted_at_id_idx is the index the public feed's order runs on, and no
-- migration in this repository declares it. It was created directly in production, so a database rebuilt from
-- supabase/migrations has no such index and the feed silently loses its ordered path - PostgREST would sort instead
-- of walking an index. The null placement is not cosmetic: 84,779 of 794,497 active rows carry a null posted_at
-- (24 Dec 2026, `count(*) filter (where posted_at is null)` on public.jobs where is_active and status = 'active'),
-- and a plain `posted_at DESC` index sorts nulls FIRST, which would put those rows at the head of the list instead
-- of the tail. The terminal-segment design assumes the tail.
--
-- The definition below is copied from production's own pg_get_indexdef, not reconstructed. Do not "normalise" it:
-- NULLS LAST and the exact predicate ((is_active = true) AND (status = 'active')) are the point, and a rebuild that
-- changed either would reorder the feed without failing anything.
--
-- Measured in production 24 Dec 2026: 59,490,304 bytes, 7,261 pages, 793,856 tuples, 44,289 scans over 38.8 days.
--
-- IF NOT EXISTS makes this a no-op wherever the index already exists, which is every environment today, and it
-- matches the form other migrations in this directory use. It cannot rebuild a 56.7 MB index on a live table:
-- applied twice against production on 24 Dec 2026, relfilenode 3530417, 59,490,304 bytes and 7,261 pages unchanged
-- after each run, and pg_get_indexdef identical before and after.
--
-- This is the first of the 39 production-only indexes on the hot tables to get a home. The rest follow in their own
-- files, split by table, with the same rule: the definition is read from production, never reconstructed.

CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_active_posted_at_id_idx
  ON public.jobs
  USING btree (posted_at DESC NULLS LAST, id DESC)
  WHERE ((is_active = true) AND (status = 'active'::text));

-- ROLLBACK (commented, never executed):
--   This file only declares an index that production already has, so on every environment that exists today it is a
--   no-op and there is nothing to restore. On a database built from these migrations it creates one index, and the
--   undo is that index:
--     DROP INDEX CONCURRENTLY IF EXISTS public.jobs_active_posted_at_id_idx;
--   Drop it concurrently and as its own autocommit statement, for the same reason the create is concurrent: a plain
--   DROP INDEX takes an ACCESS EXCLUSIVE lock on public.jobs and blocks every write while it runs.
