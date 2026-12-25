-- ============================================================================
-- Migration: 20261226a_jobs_seniority_level.sql
-- Purpose:   Create public.jobs.seniority_level, the column the Level facet now reads.
--
--            FOUND LIVE on 2026-12-26 with no migration behind it: production carries `seniority_level` on
--            public.jobs, and neither `schema.generated.sql` nor any file in `supabase/migrations` creates it. The
--            Level facet reads it now (OR-ed beside the title keywords), so any database built from this repo - a
--            fresh local, a preview, the PostgREST fixture replay - would answer that read with
--            "column jobs.seniority_level does not exist" without this file.
--
--            Shape read from production's own catalog, not from the dump:
--              information_schema.columns  -> text / udt_name text, is_nullable YES, no default, no length
--              pg_constraint               -> jobs_seniority_level_allowed, CHECK ((seniority_level IS NULL) OR
--                                             (seniority_level = ANY (ARRAY['intern','entry','mid','senior',
--                                             'lead','director'])))
--              pg_indexes                  -> no index names the column
--
--            THE TRAP, and it is the years pair's trap again: there is NO DEFAULT and NULL is the unset state.
--            `seniority` (the other column, which the facet does not read) is `TEXT DEFAULT 'unknown'`, and
--            'unknown' is NOT in this column's allowed set - so copying the dump's shape here would make the
--            constraint reject the default the moment anything took it. Do not add a default, and do not add
--            'unknown' to the allowed set.
--
--            Populated on ~24.89% of active rows (752,047 counted: senior 67,313, lead 47,020, director 30,432,
--            entry 27,495, intern 14,898) and NULL on 564,889 of them. `mid` is allowed by the constraint and
--            production has never used it. That is why the facet OR-s this column beside the title rather than
--            replacing it: on three rows in four the column says nothing at all.
--
--            No backfill. What fills it is outside this repo, and that is a fact worth knowing rather than papering
--            over with a guess.
--
-- Status:    NOT APPLIED - owner applies in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261226a_jobs_seniority_level
-- Rollback:  alter table public.jobs drop constraint if exists jobs_seniority_level_allowed;
--            alter table public.jobs drop column if exists seniority_level;
-- ============================================================================

ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS seniority_level TEXT;

ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_seniority_level_allowed;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_seniority_level_allowed
  CHECK (
    (seniority_level IS NULL)
    OR (seniority_level = ANY (ARRAY['intern', 'entry', 'mid', 'senior', 'lead', 'director']))
  );

COMMENT ON COLUMN public.jobs.seniority_level IS
  'Seniority as the extraction states it: intern|entry|mid|senior|lead|director, NULL when unstated. Read by the Level facet beside the title keywords. Found live on 2026-12-26 with no migration behind it; filled outside this repo.';
