-- 20261225g_jobs_experience_years_pair.sql
--
-- The years pair the product reads, brought into the migration set.
--
-- These columns are production-only today: `experience_years_min` / `experience_years_max` were created by hand in
-- production and have never been in `supabase/migrations`, so a database built from the migrations alone has no such
-- columns. That was survivable while the filter read `min_experience_years` / `max_experience_years` (present since
-- 20261116b, null on every active row). It is not survivable now: 25 Dec 2026 the read side moved to this pair - the
-- years filter, the experience bands, the lean list, the readiness probe, the Pro and demo select lists, and the card's
-- years chip - so an environment without these columns loses all of them at once. This file is what makes the schema
-- reproducible again.
--
-- Additive and nullable, so it is a catalog-only change in Postgres 11+: no rewrite, no scan, no long lock. Production
-- already has the two years columns, and `IF NOT EXISTS` makes this a no-op there.
--
-- `seniority_experience` (jsonb) and `seniority_experience_version` (text) are included for the same reason: the ingest
-- writes them when the capability probe finds the columns, and a schema that cannot be rebuilt is not a schema.
--
-- `seniority_level` is deliberately NOT added here. The ingest probe reads that one column and the write then sends all
-- five, so a partial apply is the one way this change can hurt: with `seniority_level` present and the rest missing,
-- every job upsert fails with `column ... does not exist`. Leaving it out keeps the ingest write switched off in any
-- database that only has this file, which is the safe direction. The day it is wanted, all five go in one statement.

ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS experience_years_min integer,
  ADD COLUMN IF NOT EXISTS experience_years_max integer,
  ADD COLUMN IF NOT EXISTS seniority_experience jsonb,
  ADD COLUMN IF NOT EXISTS seniority_experience_version text;

COMMENT ON COLUMN public.jobs.experience_years_min IS
  'Stated minimum required years, written by the ingest from the same extractor as seniority_experience. Read by the years filter, the experience bands and the card chip (25 Dec 2026).';
COMMENT ON COLUMN public.jobs.experience_years_max IS
  'Stated maximum required years; null means unbounded ("N+"). Paired with experience_years_min.';
