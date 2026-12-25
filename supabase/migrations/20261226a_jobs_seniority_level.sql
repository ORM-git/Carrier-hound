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
--            WHY THE CONSTRAINT IS GUARDED (26 Dec 2026, review): the first version did
--            `DROP CONSTRAINT IF EXISTS` then `ADD CONSTRAINT`. On production that is a no-op with a cost -
--            ADD CONSTRAINT validates every existing row under ACCESS EXCLUSIVE on public.jobs for the length of the
--            scan, which blocks the feed's reads. On seven lakh rows that is the site down for the duration of a full
--            table scan, to install a constraint that is already there. So: the constraint is added only when
--            pg_constraint does not already carry it, it is added NOT VALID and then VALIDATE-d (a weaker lock for the
--            validation pass), and `SET LOCAL lock_timeout = '3s'` makes a lock it cannot take fail fast instead of
--            holding the table. On production the whole block is a read and does nothing.
--
--            WHY IT COMPARES THE VALUE SET, NOT THE TEXT (26 Dec 2026, review): a text comparison against a hand-typed
--            `pg_get_constraintdef` string fails on a parenthesis or a cast placement, and a raise here means the
--            migration never runs in the environment that needed it. So the check parses the allowed values out of the
--            existing definition and compares the SET plus the presence of the NULL branch. A cosmetic difference
--            passes; a different value set raises with the definition printed. The exact production text was not read
--            by the lane that wrote this (no database access); the value set and the NULL branch are what the catalog
--            read recorded, and they are what this block checks.
--
-- WHO RUNS IT, AND WHEN: the owner, in the Supabase SQL editor, then
--            `node scripts/record-migration.cjs 20261226a_jobs_seniority_level`.
--            It is a no-op on production today - the column and the identical validated constraint are already
--            there - and it does work only on a database built from this repo. Nothing applies it automatically, and
--            it must not be run against production "to be safe": there is nothing there for it to do.
--
-- Rollback:  alter table public.jobs drop constraint if exists jobs_seniority_level_allowed;
--            alter table public.jobs drop column if exists seniority_level;
-- ============================================================================

BEGIN;

-- A validation scan on a seven-lakh-row table must not sit on ACCESS EXCLUSIVE waiting for a lock it will not get.
SET LOCAL lock_timeout = '3s';

DO $$
DECLARE
  -- The value set the column is allowed to carry, and the NULL branch that makes "unstated" legal. Compared as a SET
  -- so a different cast placement or parenthesis in production's definition cannot fail the check.
  want_values text[] := ARRAY['director', 'entry', 'intern', 'lead', 'mid', 'senior'];
  have_def text;
  have_values text[];
  have_null_branch boolean;
  valid boolean;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'jobs' AND column_name = 'seniority_level'
  ) THEN
    ALTER TABLE public.jobs ADD COLUMN seniority_level text;
  END IF;

  SELECT regexp_replace(pg_get_constraintdef(c.oid), ' NOT VALID$', ''),
         c.convalidated,
         (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
            FROM regexp_matches(pg_get_constraintdef(c.oid), '''([a-z]+)''', 'g') AS m),
         (pg_get_constraintdef(c.oid) ~* 'IS NULL')
    INTO have_def, valid, have_values, have_null_branch
    FROM pg_constraint c
   WHERE c.conrelid = 'public.jobs'::regclass
     AND c.conname = 'jobs_seniority_level_allowed'
     AND c.contype = 'c';

  IF have_def IS NULL THEN
    -- A database built from this repo: install it without a validating scan, then validate separately.
    ALTER TABLE public.jobs ADD CONSTRAINT jobs_seniority_level_allowed
      CHECK ((seniority_level IS NULL) OR (seniority_level = ANY (ARRAY['intern','entry','mid','senior','lead','director']))) NOT VALID;
    ALTER TABLE public.jobs VALIDATE CONSTRAINT jobs_seniority_level_allowed;
    RAISE NOTICE 'public.jobs: added and validated jobs_seniority_level_allowed';
  ELSIF have_values IS DISTINCT FROM want_values OR NOT have_null_branch THEN
    RAISE EXCEPTION 'jobs_seniority_level_allowed exists with a different definition (values %, null branch %): %',
      have_values, have_null_branch, have_def;
  ELSIF NOT valid THEN
    ALTER TABLE public.jobs VALIDATE CONSTRAINT jobs_seniority_level_allowed;
    RAISE NOTICE 'public.jobs: jobs_seniority_level_allowed already present, validated it';
  ELSE
    -- Production: the column and the identical validated constraint are already here. Nothing to do, nothing locked.
    RAISE NOTICE 'public.jobs already carries a validated jobs_seniority_level_allowed: nothing to do';
  END IF;
END
$$;

COMMENT ON COLUMN public.jobs.seniority_level IS
  'Seniority as the extraction states it: intern|entry|mid|senior|lead|director, NULL when unstated. Read by the Level facet beside the title keywords. Found live on 2026-12-26 with no migration behind it; filled outside this repo.';

COMMIT;
