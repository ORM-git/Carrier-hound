-- skill_suggestions: the most common skills that active jobs list, for the Preferred/Excluded skills fields.
-- Owner-run, NOT applied by deploy. The app (/api/jobs/skill-suggestions) returns an empty list until this exists.
-- Names and counts only: no job ids, titles, companies or text. Spelling is the most common spelling in jobs.skills,
-- grouped by the same key the filter compares (ASCII lowercase, whitespace collapsed; see src/lib/jobs/skillKey.ts).
--
-- PRE-CHECK (expect 0 rows):
--   SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='skill_suggestions';
-- Run order: 1) this file, 2) POST-CHECK, 3) the refresh block below (once, off-peak; it reads jobs.skills of active jobs once).
-- ROLLBACK (commented):
--   DROP FUNCTION IF EXISTS public.refresh_skill_suggestions();
--   DROP TABLE IF EXISTS public.skill_suggestions;

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.skill_suggestions (
  skill_key  text PRIMARY KEY,
  skill      text NOT NULL,
  job_count  integer NOT NULL CHECK (job_count > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS skill_suggestions_count_idx ON public.skill_suggestions (job_count DESC);

ALTER TABLE public.skill_suggestions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS skill_suggestions_read ON public.skill_suggestions;
CREATE POLICY skill_suggestions_read ON public.skill_suggestions FOR SELECT TO anon, authenticated USING (true);
REVOKE ALL ON public.skill_suggestions FROM PUBLIC;
GRANT SELECT ON public.skill_suggestions TO anon, authenticated, service_role;

-- Rebuilds the table from active jobs. Keeps skills listed by at least 3 jobs, top 500. Run by the owner (or a schedule he sets).
CREATE OR REPLACE FUNCTION public.refresh_skill_suggestions()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE n integer;
BEGIN
  DELETE FROM public.skill_suggestions WHERE true;
  INSERT INTO public.skill_suggestions (skill_key, skill, job_count)
  SELECT k, mode() WITHIN GROUP (ORDER BY s) AS skill, count(DISTINCT id)::int AS job_count
  FROM (
    SELECT j.id,
           btrim(regexp_replace(sk, E'[ \t\n\r\f\v]+', ' ', 'g'), ' ') AS s,
           translate(btrim(regexp_replace(sk, E'[ \t\n\r\f\v]+', ' ', 'g'), ' '),
                     'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz') AS k
    FROM public.jobs j, unnest(j.skills) AS sk
    WHERE (j.is_active = true OR j.status = 'active') AND j.skills IS NOT NULL
  ) t
  WHERE k <> '' AND length(k) <= 60
  GROUP BY k
  HAVING count(DISTINCT id) >= 3
  ORDER BY job_count DESC
  LIMIT 500;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.refresh_skill_suggestions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_skill_suggestions() TO service_role;

COMMIT;

-- POST-CHECK (expect table exists, RLS on):
--   SELECT relrowsecurity FROM pg_class WHERE oid='public.skill_suggestions'::regclass;   -- t
--
-- REFRESH (separate run, owner, off-peak):
--   BEGIN;
--   SET LOCAL statement_timeout = '60s';
--   SET LOCAL lock_timeout = '5s';
--   SELECT public.refresh_skill_suggestions();   -- row count
--   COMMIT;
--
-- AFTER REFRESH:
--   SELECT skill, job_count FROM public.skill_suggestions ORDER BY job_count DESC LIMIT 20;
