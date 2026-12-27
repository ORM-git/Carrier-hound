-- =============================================================================
-- Row 75: live score-distribution sample. SELECT ONLY: no writes, no DDL, no functions created.
-- Scores are not stored in the DB (computed per request), so this exports a fixed sample of live jobs' SCORE
-- INPUTS as one JSON document. scripts/score-distribution-check.ts then scores the sample offline with the real
-- scorer against the golden profiles and compares the distribution with a saved baseline.
-- Sample: the same 2000 ids-by-hash every run (md5 order), active jobs only, the columns the scorer reads.
-- Save the single output cell as e.g. sample-2026-12-04.json (Supabase SQL editor: copy the cell).
-- =============================================================================
SELECT json_build_object(
  'captured_at', now(),
  'jobs', coalesce(json_agg(t ORDER BY t.h), '[]'::json)
) AS sample
FROM (
  SELECT md5(id::text) AS h, id::text AS id, title, company, location, remote, remote_scope, remote_eligibility,
         job_type, category, country, country_code, posted_at, created_at, first_seen_at,
         description, skills, salary_text
  FROM public.jobs
  WHERE status = 'active' AND is_active = true
  ORDER BY md5(id::text)
  LIMIT 2000
) t;
-- Expect: one row; sample->'jobs' has min(2000, active jobs) entries. FAIL if 0 entries (nothing to measure).
