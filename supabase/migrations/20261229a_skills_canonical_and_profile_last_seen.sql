-- 29 Dec 2026: a canonical skills array on the job, an index that can retrieve by it, and the activity timestamp the
-- list builder needs.
--
-- Why a column rather than a join table. The only query the product needs is "jobs sharing the reader's skills, last
-- 45 days, most in common". A GIN index on an array answers that as a candidate filter, and the overlap count is
-- finished in the builder over a bounded set. A job_skills table would let SQL group and count in one statement, but it
-- doubles write volume on public.jobs - the table this whole rollout exists to make cheaper - and adds a second
-- consistency surface against jobs.skills. It is also much harder to remove than to add. If per-skill browsing ever
-- becomes a page, that is the moment to revisit.
--
-- What goes in it: the canonical MATCH key of each evidenced skill, not the board's own spelling. Retrieval needs
-- "ReactJS" and "React" to overlap; display keeps reading jobs.skills, which is what the reader sees. The keys come from
-- the same extractor the scorer uses (extractSkillsFromJob -> skillMatchKey), so the column and the score cannot
-- disagree about what a job requires.
--
-- Additive and idempotent: two columns and one index, all IF NOT EXISTS. Nothing is dropped, nothing is rewritten in
-- this file. The backfill of existing rows is scripts/backfill-skills-canonical.ts, per-shard and resumable, and it is
-- not part of this migration.
--
-- Application order (owner-run, in the Supabase SQL editor):
--   1. This file, as one statement.
--   2. CREATE INDEX CONCURRENTLY, on its own, in a quiet window - see the block at the bottom. It is deliberately not
--      in this file: a plain CREATE INDEX takes a write lock on the hottest table in the schema for as long as it takes
--      to build over every row, and CONCURRENTLY cannot run inside a transaction.
--   3. node scripts/backfill-skills-canonical.ts --shard 0 --total-shards 12 (then 1..11)
--   4. node scripts/record-migration.cjs 20261229a_skills_canonical_and_profile_last_seen
--
-- Rollback (commented, never executed):
--   DROP INDEX IF EXISTS public.jobs_skills_canonical_gin;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS skills_canonical;
--   ALTER TABLE public.profiles DROP COLUMN IF EXISTS last_seen_at;

alter table public.jobs
  add column if not exists skills_canonical text[];

comment on column public.jobs.skills_canonical is
  'Canonical match keys for the skills this posting evidences (skillMatchKey of extractSkillsFromJob). Retrieval only; display reads skills.';

alter table public.profiles
  add column if not exists last_seen_at timestamptz;

comment on column public.profiles.last_seen_at is
  'Last time this reader read the feed. The list builder builds for readers inside three days. Written on a feed read; never inferred from page_views or user_events.';

-- The index is NOT created here. Run this alone, in a quiet window, when the table is not being written:
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_skills_canonical_gin
--     ON public.jobs USING gin (skills_canonical);
--
-- It is left out of the statement above on purpose: a plain CREATE INDEX holds a write lock on public.jobs while it
-- builds over every row, and ingest writes to this table continuously. CONCURRENTLY takes longer but lets writes
-- through, and it cannot run inside a transaction, so it cannot live in a file applied as one statement.
