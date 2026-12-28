-- 20261225g0_jobs_experience_years_columns.sql
--
-- The base under 20261225g_jobs_public_experience_columns.sql.
--
-- The years pair every feed path now reads (experienceFact, poolSelect's PUBLIC_COLUMNS, the Free card's chip) is
-- `jobs.experience_years_min` / `experience_years_max`. Production carries them; the repository chain never created
-- them. 20261116b declares the OLD pair (`min_experience_years`, `max_experience_years`) and no migration in the chain
-- mentions the new one, so the view applied cleanly to production and failed on every database built from the repo
-- with `column jobs.experience_years_min does not exist`. That is the opposite of what a migration is for: it is the
-- reason a fresh rehearsal, preview, local build or CI replay could not reach the schema production runs.
--
-- Shapes, read from production's catalog on 25 Dec 2026 rather than chosen here:
--   experience_years_min  numeric(4,1)  nullable  no default  ordinal 65
--   experience_years_max  numeric(4,1)  nullable  no default  ordinal 66
-- Not integer, and no index on either. Production also carries two validated check constraints, repeated below:
--   jobs_experience_years_ordered    min IS NULL OR max IS NULL OR min <= max
--   jobs_experience_years_plausible  each, when not null, >= 0 and <= 60
--
-- Both constraints are added VALIDATED OUTRIGHT, not NOT VALID and then VALIDATE: both columns are new and nullable, so
-- at the moment each constraint is added every row holds NULL and both predicates pass trivially. There is nothing to
-- validate, and NOT VALID plus VALIDATE would be two statements doing the work of one. Production's convalidated is
-- true on both, which says how they came to be there, not what a fresh chain needs - a fresh chain needs them present
-- and enforced from the start. Written here so the next reader does not take it for an oversight when they meet the
-- same constraints added NOT VALID elsewhere in the chain.
--
-- Idempotent, because this file is also the record of what production already holds: ADD COLUMN IF NOT EXISTS, and each
-- constraint guarded on pg_constraint, so applying it to a database that already carries them changes nothing.
--
-- ROLLBACK (the view selects both columns, so restore its previous definition first, then drop in this order):
--   -- re-apply supabase/migrations/20261216c_jobs_public_capture_live.sql
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_experience_years_plausible;
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_experience_years_ordered;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS experience_years_max;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS experience_years_min;
--
-- A second hole, named here and deliberately not fixed here: 20261116b declares the OLD pair as `integer`, and
-- production holds them as `numeric`. Changing an existing column's type is a different operation with a different
-- risk, and it should not ride along with the fix that gets a fresh database to build. Tracked separately.

ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS experience_years_min numeric(4,1),
  ADD COLUMN IF NOT EXISTS experience_years_max numeric(4,1);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'jobs_experience_years_ordered'
       AND conrelid = 'public.jobs'::regclass
  ) THEN
    ALTER TABLE public.jobs
      ADD CONSTRAINT jobs_experience_years_ordered
      CHECK (
        experience_years_min IS NULL
        OR experience_years_max IS NULL
        OR experience_years_min <= experience_years_max
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'jobs_experience_years_plausible'
       AND conrelid = 'public.jobs'::regclass
  ) THEN
    ALTER TABLE public.jobs
      ADD CONSTRAINT jobs_experience_years_plausible
      CHECK (
        (experience_years_min IS NULL OR (experience_years_min >= 0 AND experience_years_min <= 60))
        AND (experience_years_max IS NULL OR (experience_years_max >= 0 AND experience_years_max <= 60))
      );
  END IF;
END
$$;
