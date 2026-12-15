-- RECORD ONLY: DO NOT RUN THIS FILE.
-- It records objects that exist in the production database and are created by no migration in this repository, so that a
-- reader of supabase/schema.generated.sql can see the whole picture. Running it against production is a no-op at best;
-- running it after removing the public. qualifier is how an earlier version of this file would have written to the live
-- tables instead of to a scratch schema.
--
-- Schema-only reconstruction of the three hand-made objects in public, generated from catalogs on 2026-12-13.
-- Not a pg_dump: generated from information_schema/pg_catalog through the Supabase Management API, because no libpq
-- connection string was available so pg_dump could not run.
--
-- The three are jobs, job_locations and radar_aggregate_cache. tracked_applications and compensation_log do not exist
-- in this database at all - the tracker writes to public.applications, and compensation_log is an unwired helper whose
-- own header says the table is proposed and not created.
--
-- PROVEN: this file replays cleanly. It ran inside a transaction against a throwaway schema (public. rewritten to
-- replay_check.) and was rolled back: every table, constraint, index, policy, trigger function and trigger was
-- created with no error, and the rollback left nothing behind - no replay_check schema, jobs still 81 columns,
-- job_locations still exactly one primary key.
-- NOT PROVEN: that it reproduces production exactly. Columns, defaults, constraints, indexes, policies, triggers and
-- their functions are reproduced; grants beyond the single policy, comments, and objects in other schemas are not.
-- Proving equality needs a second database to replay into and a catalog diff.
--
-- Every statement is schema-qualified with public. DELIBERATELY, and do not strip it. An earlier version emitted
-- unqualified ALTER TABLE names, which resolve through search_path: the replay test caught it only because
-- "ADD CONSTRAINT ... PRIMARY KEY" is illegal when a primary key already exists. A benign statement - ADD COLUMN,
-- CREATE INDEX, a policy - would have run against the live production tables and succeeded silently. If this file is
-- replayed into a scratch schema, rewrite public. to that schema in the whole file; do not drop the qualifier.
--
SET statement_timeout = '0';

CREATE TABLE IF NOT EXISTS public.job_locations (
    job_id uuid NOT NULL
,    location text NOT NULL
,    country_code text
,    work_model text DEFAULT 'unknown'::text NOT NULL
,    is_primary boolean DEFAULT false NOT NULL
,    source text
,    first_seen_at timestamp with time zone DEFAULT now() NOT NULL
,    last_seen_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL
,    company text NOT NULL
,    title text NOT NULL
,    location text NOT NULL
,    remote_scope text
,    job_type text
,    salary_text text
,    description text
,    skills text[]
,    apply_url text
,    source_url text
,    first_seen_at timestamp with time zone DEFAULT now()
,    last_seen_at timestamp with time zone DEFAULT now()
,    status text DEFAULT 'active'::text
,    category text
,    country text
,    date text
,    remote boolean DEFAULT false
,    source text
,    source_job_id text
,    salary_min numeric
,    salary_max numeric
,    currency text DEFAULT 'USD'::text
,    posted_at timestamp with time zone
,    expires_at timestamp with time zone
,    is_active boolean DEFAULT true
,    created_at timestamp with time zone DEFAULT now()
,    company_id uuid
,    verified boolean DEFAULT false
,    verified_at timestamp with time zone
,    source_type text DEFAULT 'ats'::text
,    discovered_at timestamp with time zone DEFAULT now()
,    country_code character
,    remote_eligibility text DEFAULT 'unknown'::text
,    seniority text DEFAULT 'unknown'::text
,    salary_period text DEFAULT 'yearly'::text
,    categories text[] DEFAULT '{}'::text[]
,    eligible_countries text[] DEFAULT '{}'::text[]
,    search_vector tsvector
,    role_category text
,    top_keywords text[] DEFAULT '{}'::text[]
,    source_id text
,    dedupe_hash text
,    is_remote boolean DEFAULT false
,    source_priority smallint DEFAULT 2
,    logo_url text
,    canonical_domain text
,    similarity_hash_v2 text
,    salary_annual_min numeric
,    salary_annual_max numeric
,    salary_period_inferred boolean
,    salary_conversion_assumed boolean
,    skill_requirements jsonb
,    skill_requirements_version text
,    min_experience_years numeric
,    max_experience_years numeric
,    experience_years_source text
,    reposted_at timestamp with time zone
,    repost_count integer DEFAULT 0 NOT NULL
,    education_language_requirements jsonb
,    education_language_requirements_version text
,    employer_identity jsonb
,    employer_identity_version text
,    seniority_level text
,    experience_years_min numeric(4,1)
,    experience_years_max numeric(4,1)
,    seniority_experience jsonb
,    seniority_experience_version text
,    posted_at_tz_provenance text
,    applicant_count integer
,    applicant_count_source text
,    applicant_count_at timestamp with time zone
,    work_authorization_requirements jsonb
,    recruiter text
,    easy_apply boolean
,    city text
,    city_source text
,    city_metro text
,    city_status text
,    category_source text
,    category_model_version text
);

CREATE TABLE IF NOT EXISTS public.radar_aggregate_cache (
    id smallint DEFAULT 1 NOT NULL
,    payload jsonb NOT NULL
,    computed_at timestamp with time zone DEFAULT now() NOT NULL
,    total_active integer DEFAULT 0 NOT NULL
,    payload_bytes integer DEFAULT 0 NOT NULL
);

-- Constraints
ALTER TABLE public.job_locations ADD CONSTRAINT job_locations_pkey PRIMARY KEY (job_id, location);
ALTER TABLE public.jobs ADD CONSTRAINT jobs_pkey PRIMARY KEY (id);
ALTER TABLE public.radar_aggregate_cache ADD CONSTRAINT radar_aggregate_cache_pkey PRIMARY KEY (id);
ALTER TABLE public.job_locations ADD CONSTRAINT job_locations_job_id_fkey FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE SET NULL;
ALTER TABLE public.job_locations ADD CONSTRAINT job_locations_country_code_shape CHECK (((country_code IS NULL) OR (country_code ~ '^[A-Z]{2}$'::text))) NOT VALID;
ALTER TABLE public.job_locations ADD CONSTRAINT job_locations_work_model_allowed CHECK ((work_model = ANY (ARRAY['remote'::text, 'onsite'::text, 'hybrid'::text, 'unknown'::text]))) NOT VALID;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_applicant_count_nonnegative CHECK (((applicant_count IS NULL) OR (applicant_count >= 0))) NOT VALID;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_city_source_check CHECK (((city_source IS NULL) OR (city_source = ANY (ARRAY['location'::text, 'title'::text, 'description'::text]))));
ALTER TABLE public.jobs ADD CONSTRAINT jobs_city_status_check CHECK (((city_status IS NULL) OR (city_status = ANY (ARRAY['resolved'::text, 'unresolved'::text, 'remote'::text, 'multi'::text]))));
ALTER TABLE public.jobs ADD CONSTRAINT jobs_experience_years_ordered CHECK (((experience_years_min IS NULL) OR (experience_years_max IS NULL) OR (experience_years_min <= experience_years_max)));
ALTER TABLE public.jobs ADD CONSTRAINT jobs_experience_years_plausible CHECK ((((experience_years_min IS NULL) OR ((experience_years_min >= (0)::numeric) AND (experience_years_min <= (60)::numeric))) AND ((experience_years_max IS NULL) OR ((experience_years_max >= (0)::numeric) AND (experience_years_max <= (60)::numeric)))));
ALTER TABLE public.jobs ADD CONSTRAINT jobs_job_type_check CHECK ((job_type = ANY (ARRAY['job'::text, 'internship'::text, 'full-time'::text, 'part-time'::text, 'contract'::text, 'other'::text])));
ALTER TABLE public.jobs ADD CONSTRAINT jobs_posted_at_tz_provenance_allowed CHECK (((posted_at_tz_provenance IS NULL) OR (posted_at_tz_provenance = ANY (ARRAY['missing'::text, 'invalid'::text, 'unsupported-format'::text, 'explicit-offset'::text, 'date-only-utc'::text, 'naive-datetime-assumed-utc'::text, 'exact-instant'::text]))));
ALTER TABLE public.jobs ADD CONSTRAINT jobs_remote_eligibility_check CHECK ((remote_eligibility = ANY (ARRAY['worldwide'::text, 'country_restricted'::text, 'unknown'::text])));
ALTER TABLE public.jobs ADD CONSTRAINT jobs_remote_scope_check CHECK ((remote_scope = ANY (ARRAY['remote'::text, 'hybrid'::text, 'onsite'::text, 'any'::text])));
ALTER TABLE public.jobs ADD CONSTRAINT jobs_repost_consistent CHECK (((reposted_at IS NULL) OR (repost_count > 0)));
ALTER TABLE public.jobs ADD CONSTRAINT jobs_repost_count_nonnegative CHECK ((repost_count >= 0));
ALTER TABLE public.jobs ADD CONSTRAINT jobs_required_experience_bounds_check CHECK ((((min_experience_years IS NULL) OR ((min_experience_years >= (0)::numeric) AND ((min_experience_years)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text])))) AND ((max_experience_years IS NULL) OR ((max_experience_years >= (0)::numeric) AND ((max_experience_years)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text])))) AND ((min_experience_years IS NULL) OR (max_experience_years IS NULL) OR (min_experience_years <= max_experience_years))));
ALTER TABLE public.jobs ADD CONSTRAINT jobs_role_category_check CHECK (((role_category IS NULL) OR (role_category = ANY (ARRAY['SDE'::text, 'AI_ML'::text, 'CLOUD'::text, 'DATA'::text, 'OTHER'::text])))) NOT VALID;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_salary_bounds_check CHECK (((salary_min IS NULL) OR (salary_max IS NULL) OR (salary_min <= salary_max))) NOT VALID;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_salary_period_check CHECK ((salary_period = ANY (ARRAY['yearly'::text, 'monthly'::text, 'hourly'::text])));
ALTER TABLE public.jobs ADD CONSTRAINT jobs_seniority_check CHECK ((seniority = ANY (ARRAY['entry'::text, 'mid'::text, 'senior'::text, 'staff'::text, 'lead'::text, 'director'::text, 'unknown'::text])));
ALTER TABLE public.jobs ADD CONSTRAINT jobs_seniority_level_allowed CHECK (((seniority_level IS NULL) OR (seniority_level = ANY (ARRAY['intern'::text, 'entry'::text, 'mid'::text, 'senior'::text, 'lead'::text, 'director'::text]))));
ALTER TABLE public.jobs ADD CONSTRAINT jobs_source_priority_check CHECK (((source_priority IS NULL) OR (source_priority = ANY (ARRAY[1, 2])))) NOT VALID;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_source_type_check CHECK (((source_type IS NULL) OR (source_type = ANY (ARRAY['ats'::text, 'api'::text, 'feed'::text, 'direct'::text, 'greenhouse'::text, 'lever'::text, 'ashby'::text, 'smartrecruiters'::text, 'workday'::text, 'amazon'::text, 'microsoft'::text, 'jobspy'::text, 'arbeitnow'::text, 'adzuna'::text])))) NOT VALID;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_status_check CHECK ((status = ANY (ARRAY['active'::text, 'expired'::text, 'hidden'::text])));
ALTER TABLE public.radar_aggregate_cache ADD CONSTRAINT radar_aggregate_cache_id_check CHECK ((id = 1));
ALTER TABLE public.radar_aggregate_cache ADD CONSTRAINT radar_aggregate_cache_payload_bytes_check CHECK ((payload_bytes >= 0));
ALTER TABLE public.radar_aggregate_cache ADD CONSTRAINT radar_aggregate_cache_payload_check CHECK (((jsonb_typeof(payload) = 'object'::text) AND (pg_column_size(payload) <= 262144)));
ALTER TABLE public.radar_aggregate_cache ADD CONSTRAINT radar_aggregate_cache_total_active_check CHECK ((total_active >= 0));

-- Indexes (primary-key indexes are created by the constraints above)
CREATE INDEX job_locations_country_code_idx ON public.job_locations USING btree (country_code) WHERE (country_code IS NOT NULL);
CREATE INDEX idx_jobs_active_cat_srctype_id ON public.jobs USING btree (category) INCLUDE (source_type, id) WHERE (is_active AND (status = 'active'::text));
CREATE INDEX idx_jobs_active_category ON public.jobs USING btree (category) WHERE (is_active = true);
CREATE INDEX idx_jobs_active_category_first_seen ON public.jobs USING btree (category, first_seen_at DESC, id DESC) WHERE ((is_active = true) AND (status = 'active'::text));
CREATE INDEX idx_jobs_active_category_posted_at ON public.jobs USING btree (category, posted_at DESC NULLS LAST, id DESC) WHERE ((status = 'active'::text) AND (is_active = true));
CREATE INDEX idx_jobs_active_country ON public.jobs USING btree (country, country_code) WHERE (is_active = true);
CREATE INDEX idx_jobs_active_country_category ON public.jobs USING btree (country_code, category) INCLUDE (source_type) WHERE (is_active AND (status = 'active'::text));
CREATE INDEX idx_jobs_active_created_at ON public.jobs USING btree (created_at DESC) WHERE ((is_active = true) AND (status = 'active'::text));
CREATE INDEX idx_jobs_active_first_seen_id ON public.jobs USING btree (first_seen_at DESC, id DESC) WHERE ((is_active = true) AND (status = 'active'::text));
CREATE INDEX idx_jobs_active_posted_at_desc ON public.jobs USING btree (posted_at DESC) WHERE (is_active = true);
CREATE INDEX idx_jobs_active_posted_first_seen ON public.jobs USING btree (posted_at DESC, first_seen_at DESC, id DESC) WHERE ((is_active = true) AND (status = 'active'::text));
CREATE INDEX idx_jobs_active_remote_posted ON public.jobs USING btree (posted_at DESC NULLS LAST) WHERE ((is_active = true) AND (status = 'active'::text) AND (remote = true));
CREATE INDEX idx_jobs_active_remote_scope_first_seen ON public.jobs USING btree (remote_scope, first_seen_at DESC, id DESC) WHERE ((is_active = true) AND (status = 'active'::text));
CREATE INDEX idx_jobs_active_role_category ON public.jobs USING btree (role_category) WHERE (is_active = true);
CREATE INDEX idx_jobs_active_salary_min_first_seen ON public.jobs USING btree (salary_min, first_seen_at DESC, id DESC) WHERE ((is_active = true) AND (status = 'active'::text) AND (salary_min IS NOT NULL));
CREATE INDEX idx_jobs_active_similarity_hash_v2 ON public.jobs USING btree (similarity_hash_v2) WHERE (is_active = true);
CREATE INDEX idx_jobs_company_trgm ON public.jobs USING gin (company gin_trgm_ops);
CREATE INDEX idx_jobs_created_at_all ON public.jobs USING btree (created_at DESC);
CREATE INDEX idx_jobs_location_trgm ON public.jobs USING gin (location gin_trgm_ops);
CREATE INDEX idx_jobs_part_time_active_posted ON public.jobs USING btree (posted_at DESC NULLS LAST) WHERE ((is_active = true) AND (status = 'active'::text) AND (job_type = 'part-time'::text));
CREATE UNIQUE INDEX idx_jobs_source_id_source_job_id_uniq_all ON public.jobs USING btree (source_id, source_job_id);
CREATE INDEX idx_jobs_source_job_id ON public.jobs USING btree (source_job_id);
CREATE INDEX idx_jobs_title_trgm ON public.jobs USING gin (title gin_trgm_ops);
CREATE INDEX jobs_active_country_type_posted_idx ON public.jobs USING btree (country_code, job_type, posted_at DESC NULLS LAST, id DESC) WHERE ((status = 'active'::text) AND (is_active = true) AND ((source_type IS NULL) OR (source_type <> 'jobspy'::text)));
CREATE INDEX jobs_active_discovered_idx ON public.jobs USING btree (discovered_at DESC, id DESC) WHERE ((is_active = true) AND (status = 'active'::text));
CREATE INDEX jobs_active_match_covering_idx ON public.jobs USING btree (verified DESC, posted_at DESC NULLS LAST, id DESC) INCLUDE (source_type, country_code, location, job_type, remote, remote_scope, title, category, salary_min) WHERE ((is_active = true) AND (status = 'active'::text));
CREATE INDEX jobs_active_posted_at_id_idx ON public.jobs USING btree (posted_at DESC NULLS LAST, id DESC) WHERE ((is_active = true) AND (status = 'active'::text));
CREATE INDEX jobs_active_verified_idx ON public.jobs USING btree (country_code, seniority, job_type) WHERE ((is_active = true) AND (status = 'active'::text));
CREATE UNIQUE INDEX jobs_apply_url_unique ON public.jobs USING btree (apply_url) WHERE (apply_url IS NOT NULL);
CREATE INDEX jobs_categories_gin_idx ON public.jobs USING gin (categories);
CREATE INDEX jobs_city_active_idx ON public.jobs USING btree (country_code, city) WHERE ((city IS NOT NULL) AND is_active);
CREATE INDEX jobs_company_active_posted_idx ON public.jobs USING btree (company_id, posted_at DESC NULLS LAST, id DESC) WHERE ((is_active = true) AND (status = 'active'::text));
CREATE INDEX jobs_company_id_idx ON public.jobs USING btree (company_id) WHERE (is_active = true);
CREATE INDEX jobs_company_idx ON public.jobs USING btree (company);
CREATE INDEX jobs_feed_covering_idx ON public.jobs USING btree (posted_at DESC NULLS LAST, id DESC) INCLUDE (remote_eligibility, created_at, first_seen_at, source_type, country_code, location, job_type, remote, remote_scope, title, category, salary_min) WHERE ((is_active = true) AND (status = 'active'::text));
CREATE INDEX jobs_feed_order_idx ON public.jobs USING btree (verified DESC, posted_at DESC NULLS LAST, id DESC) INCLUDE (salary_min, salary_max, currency, salary_period) WHERE (status = 'active'::text);
CREATE INDEX jobs_part_time_match_sort_idx ON public.jobs USING btree (verified DESC, posted_at DESC NULLS LAST, id DESC) WHERE ((is_active = true) AND (status = 'active'::text) AND (job_type = 'part-time'::text));
CREATE INDEX jobs_salary_usd_feed_idx ON public.jobs USING btree ((
CASE
    WHEN ((currency IS NOT NULL) AND (currency <> ALL (ARRAY['USD'::text, 'EUR'::text, 'GBP'::text, 'INR'::text, 'CAD'::text, 'AUD'::text]))) THEN NULL::numeric
    ELSE ((salary_min * (
    CASE salary_period
        WHEN 'monthly'::text THEN 12
        WHEN 'weekly'::text THEN 52
        WHEN 'daily'::text THEN 260
        WHEN 'hourly'::text THEN 2080
        ELSE 1
    END)::numeric) /
    CASE currency
        WHEN 'EUR'::text THEN 0.92
        WHEN 'GBP'::text THEN 0.79
        WHEN 'INR'::text THEN 84.0
        WHEN 'CAD'::text THEN 1.38
        WHEN 'AUD'::text THEN 1.52
        ELSE 1.0
    END)
END), posted_at DESC NULLS LAST, id DESC) INCLUDE (job_type, country_code) WHERE (status = 'active'::text);
CREATE INDEX jobs_search_vector_idx ON public.jobs USING gin (search_vector);
CREATE INDEX jobs_skill_keys_gin ON public.jobs USING gin (advanced_skill_keys(skills));
CREATE INDEX jobs_status_idx ON public.jobs USING btree (status);
CREATE INDEX jobs_type_country_active_idx ON public.jobs USING btree (job_type, country_code) WHERE (status = 'active'::text);
CREATE INDEX jobs_verified_status_idx ON public.jobs USING btree (verified, is_active);

-- RLS policies
CREATE POLICY jobs_service_role_access ON public.jobs AS PERMISSIVE FOR ALL TO service_role USING (true) WITH CHECK (true);

-- RLS enabled state
ALTER TABLE public.job_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.radar_aggregate_cache ENABLE ROW LEVEL SECURITY;

-- Trigger functions referenced above (must exist before the triggers are created)
CREATE OR REPLACE FUNCTION public.jobs_search_vector_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  NEW.search_vector :=
    setweight(to_tsvector('english', coalesce(NEW.title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(NEW.company, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(NEW.description, '')), 'C');
  RETURN NEW;
END
$function$;
CREATE OR REPLACE FUNCTION public.touch_job_last_seen()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
IF NEW.last_seen_at IS DISTINCT FROM OLD.last_seen_at THEN
RETURN NEW;
END IF;
IF current_setting('careermonke.skip_touch_last_seen', true) = 'on' THEN
NEW.last_seen_at := OLD.last_seen_at;
RETURN NEW;
END IF;
IF current_setting('careermonke.scraper_refresh', true) = 'on' THEN
NEW.last_seen_at := now();
RETURN NEW;
END IF;
NEW.last_seen_at := OLD.last_seen_at;
RETURN NEW;
END;
$function$;

-- Triggers
CREATE TRIGGER jobs_touch_last_seen BEFORE UPDATE ON public.jobs FOR EACH ROW EXECUTE FUNCTION touch_job_last_seen();
CREATE TRIGGER trg_jobs_search_vector_update BEFORE INSERT OR UPDATE OF title, company, description ON public.jobs FOR EACH ROW EXECUTE FUNCTION jobs_search_vector_update();

