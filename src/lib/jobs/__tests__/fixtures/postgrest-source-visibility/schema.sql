-- Local-only fixture for sourceVisibility.postgrest.test.ts (real PostgREST + real Postgres, never production).
-- Columns mirror supabase/schema.sql public.jobs plus later additive columns the routes select; the view is the
-- current public.jobs_public definition (supabase/schema.generated.sql).

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE authenticator LOGIN PASSWORD 'local-only' NOINHERIT;
GRANT anon, authenticated, service_role TO authenticator;

CREATE TABLE public.companies (
  id uuid PRIMARY KEY, name text NOT NULL, slug text UNIQUE NOT NULL, canonical_domain text, category text,
  logo_url text, domain text
);

CREATE TABLE public.jobs (
  id uuid PRIMARY KEY, company text NOT NULL, company_id uuid REFERENCES public.companies(id), company_slug text,
  title text NOT NULL, location text NOT NULL, country text, country_code text,
  remote boolean DEFAULT false, is_remote boolean DEFAULT false, remote_scope text, remote_eligibility text,
  job_type text, category text, role_category text, top_keywords text[] DEFAULT '{}'::text[], seniority text,
  -- Added 24 Dec with the card label: the pool select now carries BOTH taxonomy columns on every service-key read,
  -- because the card prints the section (falling back to the taxonomy category) instead of the legacy `category`.
  -- Without them the re-record answers 400 "column jobs.job_function_category does not exist" - a fixture that cannot
  -- represent the request it is supposed to pin. Names and types as production has them (job_function_section is the
  -- text column added in migration 20261220a; there is no job_function_pill column - the pill is a per-title table).
  job_function_category text, job_function_section text,
  -- Added 25 Dec with the years repoint: the pool select now carries the pair ingest fills
  -- (experience_years_min/max), so a re-record without these columns answers 400
  -- "column jobs.experience_years_min does not exist" and the recording would pin an error, not a read.
  -- Names and types as production has them. The seed rows state no years, which is what most active
  -- production rows do; the columns exist so the request can be answered at all.
  experience_years_min int, experience_years_max int,
  -- Added 29 Dec with the card-label provenance read: the pool select now carries category_source, which production
  -- has had since 14 Dec - scripts/ingest.ts:929 says so, and line 1126 probes for the column rather than assuming
  -- it. There is no migration behind it: supabase/schema.generated.sql carries 179 migrations and no
  -- category_source, and the only SQL that names the column is a NOT-APPLIED proposal. So the citation here is the
  -- production probe, not a migration file, and that drift is tracked separately. Without the column the re-record
  -- answers 400 "column jobs.category_source does not exist" - the same failure this file already records twice:
  -- a fixture that cannot represent the request pins an error instead of a read.
  category_source text,
  salary_text text, salary_min numeric, salary_max numeric, salary_period text, currency text DEFAULT 'USD',
  description text, skills text[], apply_url text, logo_url text,
  source text, source_type text, source_id text, source_job_id text, source_url text, source_priority smallint DEFAULT 2,
  dedupe_hash text, verified boolean DEFAULT false,
  posted_at timestamptz, discovered_at timestamptz, expires_at timestamptz, first_seen_at timestamptz, last_seen_at timestamptz,
  is_active boolean DEFAULT true, status text DEFAULT 'active', created_at timestamptz
);

-- Added 24 Dec with the card label: the recommended route also reads job_descriptions for rows whose own description
-- is empty, and the fixture had no such table - so the re-record captured PGRST205 "Could not find the table" as if a
-- missing table were the expected answer. A recording of a 404 is not evidence of anything.
-- Shape as production has it (migration 20261001_phase1_storage_optimization.sql:53).
-- Added 27 Dec with #3875: the recommended route's deferred read asks for
-- select=job_id,description_chars. Without the column the re-record answers 400 code 42703 "column
-- job_descriptions.description_chars does not exist", and because the route has a fallback the recording
-- then captures the fallback read instead - which certifies the pre-backfill shape while looking exactly
-- like evidence for the fix. A fixture that silently proves the wrong branch is worse than one that fails.
-- Shape as production has it (migration 20261227s_job_descriptions_description_chars.sql:39).
CREATE TABLE public.job_descriptions (
  job_id uuid PRIMARY KEY REFERENCES public.jobs(id) ON DELETE CASCADE,
  description_text text,
  description_chars integer,
  updated_at timestamptz DEFAULT now()
);

-- The write side of the feed: markProfileSeen (src/lib/jobs/profileSeen.ts) PATCHes this row on every read, and the
-- fixture had no such table, so the recording answered 404 PGRST205 "Could not find the table 'public.profiles'" - the
-- harness reporting its own gap as if it were the route's answer. Only the columns the route writes are here; the
-- fixture is not a copy of production, it is enough of it to verify the requests the routes send.
CREATE TABLE public.profiles (
  user_id uuid PRIMARY KEY, last_seen_at timestamptz, onboarding_completed_at timestamptz
);

CREATE TABLE public.user_preferences (
  user_id uuid PRIMARY KEY, roles text[], experience_level text, remote_preference text, locations text[],
  employment_types text[], categories text[], min_salary numeric, salary_currency text,
  -- Added 14 Dec with the prepool consolidation: the route's own preferences read selects both of these, and without
  -- them the re-record answers 400 "column user_preferences.eligibility_filter does not exist" - a fixture that could
  -- not represent the request it is supposed to pin.
  -- Types as production has them: the code compares eligibility_filter to booleans (top10 route:
  -- "prefs.eligibility_filter !== false", onboarding: "existingDbPrefs?.eligibility_filter ?? true"), and preferred_skills
  -- is an array the parser normalizes. A text eligibility_filter would have recorded a shape production cannot hold.
  eligibility_filter boolean, preferred_skills text[]
);

-- Added 25 Dec with the Free selects' years pair: #3607 makes the jobs_public reads ask for
-- experience_years_min/max, and production's view has carried them since 2026-12-25T16:15:45Z (36 to 38 columns,
-- ACL unchanged, no CASE arm - years are not paywalled). Without them here the re-record answers 400
-- "column jobs_public.experience_years_min does not exist" and pins a 503 as if the route were broken; the fixture
-- has to be able to represent the request it pins, and the view has to look like the one production serves.
CREATE VIEW public.jobs_public AS
SELECT id, title, location, remote, remote_scope, remote_eligibility, job_type, category, country, country_code,
  seniority, verified, source_type, first_seen_at, last_seen_at, discovered_at, posted_at, created_at, status, is_active,
  experience_years_min, experience_years_max,
  'Verified Employer'::text AS company, NULL::text AS salary_text, NULL::text AS description, NULL::text AS apply_url,
  '{}'::text[] AS skills, role_category, COALESCE(top_keywords, '{}'::text[]) AS top_keywords,
  COALESCE(is_remote, remote, false) AS is_remote
FROM public.jobs
WHERE is_active = true OR status = 'active';

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT SELECT ON public.jobs_public TO anon, authenticated, service_role;
GRANT SELECT ON public.jobs, public.companies, public.user_preferences, public.job_descriptions TO service_role;
-- The feed's own bookkeeping write (markProfileSeen): the route updates this row as the service role on every read.
GRANT SELECT, UPDATE ON public.profiles TO service_role;
GRANT SELECT ON public.job_descriptions TO anon, authenticated;

INSERT INTO public.companies (id, name, slug, domain) VALUES
  ('c0000000-0000-4000-8000-000000000001', 'Acme', 'acme', 'acme.example'),
  ('c0000000-0000-4000-8000-000000000002', 'Globex', 'globex', 'globex.example');

-- id suffix: 1xx visible provider rows, 2xx jobspy (must stay hidden), 3xx NULL source_type (must stay visible).
INSERT INTO public.jobs (id, company, company_id, title, location, country_code, remote, is_remote, remote_scope, job_type,
  category, source, source_type, status, is_active, posted_at, created_at, first_seen_at, description, skills, apply_url) VALUES
  ('00000000-0000-4000-8000-000000000101', 'Acme',   'c0000000-0000-4000-8000-000000000001', 'Machine Learning Engineer', 'Bengaluru, India', 'IN', false, false, 'onsite', 'full-time', 'ai', 'greenhouse', 'greenhouse', 'active', true, '2026-11-24T10:00:00Z', '2026-11-24T10:00:00Z', '2026-11-24T10:00:00Z', 'ML', '{Python}', 'https://jobs.example/101'),
  ('00000000-0000-4000-8000-000000000201', 'Acme',   'c0000000-0000-4000-8000-000000000001', 'Machine Learning Engineer', 'Bengaluru, India', 'IN', false, false, 'onsite', 'full-time', 'engineering', 'linkedin',   'jobspy',     'active', true, '2026-11-24T23:00:00Z', '2026-11-24T23:00:00Z', '2026-11-24T23:00:00Z', 'ML', '{Python}', 'https://jobs.example/201'),
  ('00000000-0000-4000-8000-000000000301', 'Globex', 'c0000000-0000-4000-8000-000000000002', 'AI Research Scientist',     'Remote',           'US', true,  true,  'remote', 'full-time', 'ai',          NULL,         NULL,         'active', true, '2026-11-24T09:00:00Z', '2026-11-24T09:00:00Z', '2026-11-24T09:00:00Z', 'AI', '{PyTorch}', 'https://jobs.example/301'),
  ('00000000-0000-4000-8000-000000000202', 'Globex', 'c0000000-0000-4000-8000-000000000002', 'AI Platform Lead',          'Remote',           'US', true,  true,  'remote', 'full-time', 'ai',          'indeed',     'jobspy',     'active', true, '2026-11-24T22:00:00Z', '2026-11-24T22:00:00Z', '2026-11-24T22:00:00Z', 'AI', '{Go}', 'https://jobs.example/202'),
  ('00000000-0000-4000-8000-000000000102', 'Acme',   'c0000000-0000-4000-8000-000000000001', 'Data Analyst',              'Pune (Hybrid)',    'IN', false, false, 'hybrid', 'full-time', 'data',        'lever',      'lever',      'active', true, '2026-11-24T08:00:00Z', '2026-11-24T08:00:00Z', '2026-11-24T08:00:00Z', 'SQL', '{SQL}', 'https://jobs.example/102'),
  ('00000000-0000-4000-8000-000000000203', 'Acme',   'c0000000-0000-4000-8000-000000000001', 'Data Analyst',              'Remote India',     'IN', false, false, 'remote', 'full-time', 'data',        'naukri',     'jobspy',     'active', true, '2026-11-24T21:00:00Z', '2026-11-24T21:00:00Z', '2026-11-24T21:00:00Z', 'SQL', '{SQL}', 'https://jobs.example/203'),
  ('00000000-0000-4000-8000-000000000103', 'Globex', 'c0000000-0000-4000-8000-000000000002', 'Senior Data Engineer',      'Berlin, Germany',  'DE', true,  true,  'remote', 'full-time', 'data', 'arbeitnow',  'arbeitnow',  'active', true, '2026-11-24T07:00:00Z', '2026-11-24T07:00:00Z', '2026-11-24T07:00:00Z', 'ETL', '{Spark}', 'https://jobs.example/103'),
  ('00000000-0000-4000-8000-000000000104', 'Acme',   'c0000000-0000-4000-8000-000000000001', 'Analytics Manager',         'Hyderabad, India', 'IN', false, false, 'onsite', 'full-time', 'operations',  'adzuna',     'adzuna',     'active', true, '2026-11-24T06:00:00Z', '2026-11-24T06:00:00Z', '2026-11-24T06:00:00Z', 'BI', '{Tableau}', 'https://jobs.example/104'),
  ('00000000-0000-4000-8000-000000000302', 'Globex', 'c0000000-0000-4000-8000-000000000002', 'Backend Engineer',          'Remote - US',      'US', false, false, 'any',    'full-time', 'engineering', NULL,         NULL,         'active', true, '2026-11-24T05:00:00Z', '2026-11-24T05:00:00Z', '2026-11-24T05:00:00Z', 'API', '{Go}', 'https://jobs.example/302'),
  ('00000000-0000-4000-8000-000000000204', 'Globex', 'c0000000-0000-4000-8000-000000000002', 'Backend Engineer',          'Remote',           'US', true,  true,  'remote', 'full-time', 'engineering', 'linkedin',   'jobspy',     'active', true, '2026-11-24T20:00:00Z', '2026-11-24T20:00:00Z', '2026-11-24T20:00:00Z', 'API', '{Go}', 'https://jobs.example/204'),
  ('00000000-0000-4000-8000-000000000105', 'Acme',   'c0000000-0000-4000-8000-000000000001', 'Frontend Developer',        'Hybrid - London',  'GB', false, false, 'hybrid', 'full-time', 'engineering', 'ashby',      'ashby',      'active', true, '2026-11-24T04:00:00Z', '2026-11-24T04:00:00Z', '2026-11-24T04:00:00Z', 'UI', '{React}', 'https://jobs.example/105'),
  ('00000000-0000-4000-8000-000000000106', 'Globex', 'c0000000-0000-4000-8000-000000000002', 'LLM Engineer',              'Chennai, India',   'IN', false, false, 'onsite', 'full-time', 'ai',          'workday',    'workday',    'active', true, '2026-11-24T03:00:00Z', '2026-11-24T03:00:00Z', '2026-11-24T03:00:00Z', 'LLM', '{Python}', 'https://jobs.example/106'),
  ('00000000-0000-4000-8000-000000000205', 'Globex', 'c0000000-0000-4000-8000-000000000002', 'NLP Engineer',              'Chennai, India',   'IN', false, false, 'onsite', 'full-time', NULL,          'naukri',     'jobspy',     'active', true, '2026-11-24T19:00:00Z', '2026-11-24T19:00:00Z', '2026-11-24T19:00:00Z', 'NLP', '{Python}', 'https://jobs.example/205'),
  ('00000000-0000-4000-8000-000000000107', 'Acme',   'c0000000-0000-4000-8000-000000000001', 'Product Designer',          'Remote',           'US', true,  true,  'remote', 'full-time', 'design',      'lever',      'lever',      'active', true, '2026-11-24T02:00:00Z', '2026-11-24T02:00:00Z', '2026-11-24T02:00:00Z', 'UX', '{Figma}', 'https://jobs.example/107'),
  ('00000000-0000-4000-8000-000000000303', 'Acme',   'c0000000-0000-4000-8000-000000000001', 'Sales Executive',           'Mumbai, India',    'IN', false, false, 'onsite', 'full-time', 'sales',       NULL,         NULL,         'active', true, '2026-11-24T01:00:00Z', '2026-11-24T01:00:00Z', '2026-11-24T01:00:00Z', 'Sales', '{CRM}', 'https://jobs.example/303'),
  ('00000000-0000-4000-8000-000000000108', 'Globex', 'c0000000-0000-4000-8000-000000000002', 'Database Administrator',    'Remote',           'US', true,  true,  'remote', 'full-time', 'data', 'smartrecruiters', 'smartrecruiters', 'active', true, '2026-11-24T00:30:00Z', '2026-11-24T00:30:00Z', '2026-11-24T00:30:00Z', 'DBA', '{Postgres}', 'https://jobs.example/108'),
  ('00000000-0000-4000-8000-000000000109', 'Acme',   'c0000000-0000-4000-8000-000000000001', 'Data Scientist',            'Remote',           'US', true,  true,  'remote', 'full-time', 'data',        'greenhouse', 'greenhouse', 'expired', false, '2026-11-23T00:00:00Z', '2026-11-23T00:00:00Z', '2026-11-23T00:00:00Z', 'DS', '{R}', 'https://jobs.example/109');
