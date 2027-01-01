-- 20261229g_job_function_tags_many_per_job.sql
--
-- NOT APPLIED. Read in production on 1 Jan 2027: job_function_pill_phrases and job_function_words() do not exist there. Do
-- not write a query that expects either. 20270101n does the part of this file that row 384 needed.
-- Do not apply this file after it.
--
-- One job, several job functions (owner, 29 Dec 2026: "Han uska jese arha he kardo hamara pills").
--
-- WHAT IS ALREADY THERE, and is not created again here: public.job_function_tags (20261224f), keyed (job_id, rank),
-- one row per classified job, rank 1 = the pair in jobs.job_function_category / _section. This file is the change from
-- that table to one that holds several functions per job. It writes no tag row and changes no answer a reader gets:
-- the rows come from scripts/backfill-job-function-tags.ts, and the read path is the read-path migration (its version is assigned when it lands).
--
--   1. job_function_tags: a key that makes "one row per job per function" true, and the two values a page is
--      ordered by, with one index per filter level in the feed's own order and two for a pick of several names.
--   2. job_function_pill_phrases: which pill names may add a second function to a job.
--   3. job_function_tags_sync(ids): the one writer. The triggers and the backfill both call it.
--   4. The insert trigger and the update trigger call it, the second also when the title, posted_at or verified changes.
--   5. job_function_facet_counts counts rank 1 alone until the read-path migration (its version is assigned when it lands), so the sheet never lists a pill the filter
--      cannot serve yet.
--
-- THE RULE FOR A SECOND FUNCTION. Rank 1 stays the stored column pair. A job also gets every pill whose name its title
-- states word for word, with that pill's own category and section. "Pharmacy Data Analyst" keeps its pharmacy function
-- and gets Data Analyst. Four kinds of name add nothing, because the name alone does not say which function it means:
--   * a name of one word (Architect, Controller, Auditor): 23 of the 288;
--   * a name that stands under two categories (Network Engineer, Program Manager, Business Analyst): 12;
--   * a name with a comma ("Machine Learning, Ads"), which nobody writes in a title: 11;
--   * four that a read of real titles showed wrong: Case Manager (nurses, counsellors), Systems Engineer (control,
--     electrical, GNC), Automation Engineer (QA, infrastructure), Engineering Manager (RF, validation).
-- That leaves 238. To take a name out later, delete its row and run the backfill again.
-- A job with no stored category gets no tag at all: a title outside the map stays unclassified (24 Dec decision).
--
-- LIMIT, recorded and not closed here: Jobright also matches on the text of the job, so a join table alone is not full
-- parity with it.
--
-- LOCKS: the index builds block writes to job_function_tags, and through its trigger ingest inserts on jobs, while they
-- run: 2.7 s in total for 554,000 tag rows on a local PostgreSQL 16. Apply it between ingest runs.
--
-- ROLLBACK (manual, in the SQL editor), after the read-path migration (its version is assigned when it lands) is rolled back:
--   DROP TRIGGER IF EXISTS trg_job_function_tags_follow_job ON public.jobs;
--   DROP FUNCTION IF EXISTS public.job_function_tags_follow_job();
--   DELETE FROM public.job_function_tags WHERE rank > 1;
--   -- run sections 3 and 5 of 20261224f_job_function_tags.sql and all of 20261227u_job_function_tag_on_write.sql again
--   DROP FUNCTION IF EXISTS public.job_function_tags_backfill_batch(uuid, integer);
--   DROP FUNCTION IF EXISTS public.job_function_tags_sync(uuid[]);
--   DROP TABLE IF EXISTS public.job_function_pill_phrases;
--   DROP FUNCTION IF EXISTS public.job_function_words(text);
--   DROP INDEX IF EXISTS public.job_function_tags_one_per_function, public.job_function_tags_category_feed_idx,
--     public.job_function_tags_section_feed_idx, public.job_function_tags_pill_feed_idx,
--     public.job_function_tags_feed_idx, public.job_function_tags_verified_feed_idx;
--   ALTER TABLE public.job_function_tags DROP COLUMN IF EXISTS posted_at, DROP COLUMN IF EXISTS verified;
-- jobs.job_function_category and _section are not touched by this file, so nothing on jobs needs undoing.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. The table ------------------------------------------------------------------------------------------------------

ALTER TABLE public.job_function_tags
  ADD COLUMN IF NOT EXISTS posted_at timestamptz,
  ADD COLUMN IF NOT EXISTS verified boolean;
COMMENT ON COLUMN public.job_function_tags.posted_at IS
  'Copy of jobs.posted_at, kept by job_function_tags_sync. It is here so that one index holds both the filter and the feed order.';
COMMENT ON COLUMN public.job_function_tags.verified IS
  'Copy of jobs.verified, kept by job_function_tags_sync, for the search order that puts verified jobs first.';

-- One row per job per function. NULLS NOT DISTINCT because section and pill can be null.
CREATE UNIQUE INDEX IF NOT EXISTS job_function_tags_one_per_function
  ON public.job_function_tags (job_id, category, section, pill) NULLS NOT DISTINCT;

CREATE INDEX IF NOT EXISTS job_function_tags_category_feed_idx
  ON public.job_function_tags (category, posted_at DESC NULLS LAST, job_id DESC);
CREATE INDEX IF NOT EXISTS job_function_tags_section_feed_idx
  ON public.job_function_tags (section, posted_at DESC NULLS LAST, job_id DESC);
CREATE INDEX IF NOT EXISTS job_function_tags_pill_feed_idx
  ON public.job_function_tags (pill, posted_at DESC NULLS LAST, job_id DESC) WHERE pill IS NOT NULL;
-- Several names at once: walked in the page's order, with the names tested inside the index. The second is search's
-- match order, which puts verified jobs first.
CREATE INDEX IF NOT EXISTS job_function_tags_feed_idx
  ON public.job_function_tags (posted_at DESC NULLS LAST, job_id DESC) INCLUDE (category, section, pill, rank);
CREATE INDEX IF NOT EXISTS job_function_tags_verified_feed_idx
  ON public.job_function_tags (verified DESC, posted_at DESC NULLS LAST, job_id DESC) INCLUDE (category, section, pill, rank);

COMMENT ON TABLE public.job_function_tags IS
  'One row per job per job function. rank 1 is the pair in jobs.job_function_category and _section; ranks 2 and up are the pills the title names (job_function_pill_phrases). Written only by job_function_tags_sync.';
-- 2. The names that may add a function ------------------------------------------------------------------------------

-- Lower case, punctuation to single spaces, padded, so that a phrase test cannot match inside a word.
CREATE OR REPLACE FUNCTION public.job_function_words(p_text text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO ''
AS $function$
  SELECT ' ' || btrim(regexp_replace(replace(replace(replace(lower(p_text), 'c++', 'cpp'), 'c#', 'csharp'), '.net', 'dotnet'),
                                     '[^a-z0-9]+', ' ', 'g')) || ' ';
$function$;
REVOKE ALL ON FUNCTION public.job_function_words(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_words(text) TO service_role;

CREATE TABLE IF NOT EXISTS public.job_function_pill_phrases (
  category text NOT NULL,
  section  text NOT NULL,
  pill     text NOT NULL,
  -- "Site Reliability Engineer (SRE)" is looked for without its bracket.
  phrase   text NOT NULL GENERATED ALWAYS AS (public.job_function_words(regexp_replace(pill, '\([^)]*\)', '', 'g'))) STORED,
  PRIMARY KEY (category, section, pill)
);
ALTER TABLE public.job_function_pill_phrases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.job_function_pill_phrases FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.job_function_pill_phrases TO service_role;
COMMENT ON TABLE public.job_function_pill_phrases IS
  'The 238 pill names that add a second job function when a title states them word for word. The rule and what it leaves out: 20261229g.';

INSERT INTO public.job_function_pill_phrases (category, section, pill)
SELECT v.category, v.section, pill
FROM (VALUES
  ('Software/Internet/AI', 'Backend Engineering', ARRAY['Backend Engineer', 'Full Stack Engineer', 'Python Engineer', 'Java Engineer', 'C/C++ Engineer', '.Net Engineer', 'Golang Engineer', 'Salesforce Developer', 'Blockchain Engineer']),
  ('Software/Internet/AI', 'Data & Analytics', ARRAY['Data Analyst', 'Data Scientist', 'Data Engineer', 'Business/BI Analyst', 'Power BI Developer', 'ETL Developer', 'Data Warehouse Engineer']),
  ('Software/Internet/AI', 'Machine Learning & AI', ARRAY['Machine Learning Engineer', 'AI Engineer', 'Machine Learning/AI Researcher', 'LLM Engineer', 'Data Annotation/AI Tutor']),
  ('Software/Internet/AI', 'Frontend/Mobile/Game', ARRAY['Frontend Software Engineer', 'React Developer', 'UI/UX Developer', 'Android Developer', 'Game Developer', 'iOS/Swift Developer', 'Flutter Developer', 'Unity Developer', 'Unreal Engine Developer', 'AR/VR Developer']),
  ('Software/Internet/AI', 'System Reliability & Security', ARRAY['Cyber Security Analyst', 'Cyber Security Engineer', 'Cloud Security Engineer', 'Network Security Engineer', 'Site Reliability Engineer (SRE)', 'SoC Analyst']),
  ('Software/Internet/AI', 'Technical Support', ARRAY['IT Support Specialist', 'Help Desk Technician/Desktop Support Technician', 'Database Administrator', 'System Administrator', 'Network Support Specialist', 'Salesforce Administrator']),
  ('Software/Internet/AI', 'Testing', ARRAY['Software Testing/Quality Assurance Engineer', 'Automation Test Engineer', 'QA Manager']),
  ('Software/Internet/AI', 'Project Management', ARRAY['Technical Project Manager', 'Scrum Master']),
  ('Software/Internet/AI', 'Technical Leadership', ARRAY['Software Architect', 'Engineering Director/VP']),
  ('Software/Internet/AI', 'Technical Sales', ARRAY['Solutions Architect/Forward Deployed Engineer', 'Technical Writing', 'Developer Relations', 'Technical Account Manager']),
  ('Consulting', 'IT Consulting', ARRAY['Data Consultant', 'IT Consultant', 'Cyber Security Consultant']),
  ('Consulting', 'Business Strategy & Management Consulting', ARRAY['Business Strategy Consultant', 'Market Research Analyst', 'Operations Consultant', 'Change Management Consultant']),
  ('Consulting', 'Financial Advisory', ARRAY['Financial Consultant', 'Risk Management Consultant', 'Mergers & Acquisitions (M&A) Consultant']),
  ('Marketing', 'SEO and Content Marketing', ARRAY['Content Marketing/Strategy', 'Social Media Management']),
  ('Marketing', 'Brand and Communications Marketing', ARRAY['Brand Manager', 'Public Relations', 'Event Marketing Specialist', 'Community Manager']),
  ('Marketing', 'Growth Marketing', ARRAY['Growth Marketing', 'Performance Marketing', 'Advertising Specialist']),
  ('Marketing', 'Product Marketing', ARRAY['Product Marketing']),
  ('Marketing', 'Lifecycle and Email Marketing', ARRAY['Email Marketing', 'Lifecycle Marketing']),
  ('Finance', 'Investment/Financing', ARRAY['Financial Analyst', 'Quantitative Analyst/Researcher', 'Equity Analyst', 'Portfolio Manager', 'Asset Manager', 'Investment Manager', 'Securities Trader']),
  ('Finance', 'Banking', ARRAY['Credit Analyst', 'Investment Banker', 'Commercial Banker', 'Loan Officer']),
  ('Finance', 'VC/PE', ARRAY['Investment Analyst/Associate', 'Portfolio Operations Manager', 'Investor Relations Manager', 'Investment Direct/VP', 'Investment Partner', 'Fundraising Manager']),
  ('Finance', 'Corporate Finance', ARRAY['Corporate Finance Analyst']),
  ('Product', 'Product Management', ARRAY['Product Manager', 'Product Analyst', 'Technical Product Manager', 'AI Product Manager', 'Game Designer']),
  ('Healthcare', 'Healthcare IT', ARRAY['Healthcare Data Analyst', 'Healthcare Data Scientist', 'Healthcare IT Specialist', 'EHR (Electronic Health Records) System Administrator']),
  ('Healthcare', 'Health Product & Operations Management', ARRAY['Health Product Manager', 'Healthcare Quality Improvement Specialist', 'Clinical Operations Manager', 'Healthcare Compliance Manager']),
  ('Healthcare', 'Clinical & Regulatory', ARRAY['Clinical Research Associate', 'Clinical Research Scientist', 'Medical Writer', 'Regulatory Affairs Specialist']),
  ('Healthcare', 'Drug Discovery & Development', ARRAY['Formulation Scientist', 'DMPK Scientist']),
  ('Healthcare', 'Biomedical Engineering & Technology', ARRAY['Biomedical Engineer', 'Clinical Engineer', 'Biomedical Equipment Technician']),
  ('Electrical Engineering', 'Electronics & Hardware', ARRAY['Embedded Software Engineer', 'Electronics Engineer', 'Hardware Engineer', 'Systems Integration Engineer', 'FPGA Engineer', 'PCB Engineer', 'ASIC Engineer', 'RF (Radio Frequency) Engineer']),
  ('Electrical Engineering', 'Electrical & Automation', ARRAY['Electrical Engineer', 'Robotics Engineer', 'Controls Engineer', 'Electromechanical Engineer']),
  ('Electrical Engineering', 'Telecommunications', ARRAY['Telecommunications Engineer', 'Wireless/Antenna Engineer']),
  ('Electrical Engineering', 'Semiconductors & Chips', ARRAY['IC Design Engineer', 'Digital IC Verification Engineer', 'Analog IC Design Engineer']),
  ('Electrical Engineering', 'Testing', ARRAY['Hardware Test Engineer', 'Electrical Test Engineer']),
  ('Electrical Engineering', 'Electrical Vehicles', ARRAY['Battery Engineer', 'Motor Engineer']),
  ('Electrical Engineering', 'Aerospace Engineering', ARRAY['Aerospace Engineer']),
  ('Human Resource/Administrative/Legal', 'Executive and Administrative', ARRAY['Data Entry Clerk', 'Administrative Assistant', 'Executive Assistant', 'Office Manager', 'Chief of Staff']),
  ('Human Resource/Administrative/Legal', 'Human Resource', ARRAY['Human Resource Specialist', 'Recruiter/Sourcer', 'Recruiting Coordinator', 'HR Business Partner', 'Human Resource Manager/Director', 'Payroll Specialist']),
  ('Human Resource/Administrative/Legal', 'Legal', ARRAY['Corporate Counsel']),
  ('Sales', 'Business Development', ARRAY['Business Development']),
  ('Sales', 'Inside Sales', ARRAY['Sales Development Representative', 'Inside Sales Representative']),
  ('Sales', 'Sales Management', ARRAY['Sales Manager', 'Regional Sales Manager', 'Sales Director/VP']),
  ('Sales', 'Sales Operations', ARRAY['Sales Operations Specialist', 'Sales Support']),
  ('Sales', 'Outside Sales', ARRAY['Enterprise Sales', 'Field Sales Representative', 'Channel Sales']),
  ('Sales', 'Retail Sales', ARRAY['Retail Sales', 'Store Manager']),
  ('Sales', 'Medical Sales', ARRAY['Medical Sales', 'Medical Device Sales']),
  ('Sales', 'Financial Sales', ARRAY['Financial Advisor', 'Insurance Sales']),
  ('Sales', 'Real Estate Sales/Leasing', ARRAY['Real Estate Sales', 'Leasing Manager']),
  ('Sales', 'Automotive Sales', ARRAY['Automotive Sales']),
  ('Production/Manufacturing', 'Mechanical Design & Manufacturing', ARRAY['Mechanical Engineer', 'Manufacturing Engineer', 'Process Engineer', 'Industrial Engineer', 'Mechatronics Engineer']),
  ('Production/Manufacturing', 'Operations & Safety', ARRAY['Operations Manager/Director', 'Safety Engineer']),
  ('Production/Manufacturing', 'Quality Management', ARRAY['Quality Assurance Specialist']),
  ('Production/Manufacturing', 'Automotive R&D & Manufacturing', ARRAY['Automotive Engineer', 'Autonomous Driving System Engineer', 'Powertrain Engineer']),
  ('Production/Manufacturing', 'Chemical Engineering', ARRAY['Chemical Engineer', 'Laboratory Technician']),
  ('Production/Manufacturing', 'Environmental Protection', ARRAY['EHS (Environment, Health, Safety) Engineer']),
  ('Customer Service', 'Customer Service', ARRAY['Customer Service Representative', 'Customer Service Manager']),
  ('Customer Service', 'Customer Support', ARRAY['Customer Support']),
  ('Customer Service', 'Customer Success', ARRAY['Customer Success']),
  ('Creative & Design', 'UI/UX Design', ARRAY['UX Designer', 'UI Designer', 'Graphic Designer', 'UX Researcher']),
  ('Creative & Design', 'Art/3D/Animation', ARRAY['Creative/Art Director', 'Video Editor', '3D Designer', 'Motion Designer']),
  ('Creative & Design', 'Environmental Design', ARRAY['Interior Designer', 'Landscape Designer']),
  ('Creative & Design', 'Industrial Design', ARRAY['Industrial Designer']),
  ('Logistics/Supply Chain', 'Supply Chain Management', ARRAY['Supply Chain Manager', 'Inventory Manager']),
  ('Logistics/Supply Chain', 'Logistics Operations', ARRAY['Logistics Manager', 'Warehouse Manager', 'Distribution Center Manager']),
  ('Logistics/Supply Chain', 'Procurement and Facilities', ARRAY['Procurement Manager', 'Facilities Manager']),
  ('Public Sector and Government', 'Non-profit', ARRAY['Volunteer Coordinator', 'Fundraising Coordinator']),
  ('Public Sector and Government', 'Policy and Planning', ARRAY['Policy Analyst']),
  ('Public Sector and Government', 'Public Administration', ARRAY['Government Relations Manager']),
  ('Legal Services', 'Compliance & Risk Management', ARRAY['Compliance Specialist']),
  ('Legal Services', 'Paralegals & Legal Support', ARRAY['Legal Assistant']),
  ('Legal Services', 'Legal Operations & Administration', ARRAY['Legal Operations Manager', 'Court Clerk']),
  ('Legal Services', 'Legal Practice', ARRAY['Intellectual Property Lawyer', 'Litigation Lawyer', 'Immigration Lawyer', 'Criminal Lawyer', 'Family Lawyer']),
  ('Education and Training', 'Academic Teaching', ARRAY['Higher Education Teaching', 'K-12 Teaching']),
  ('Education and Training', 'Corporate Training and Development', ARRAY['Corporate Training and Development']),
  ('Education and Training', 'Educational Administration', ARRAY['Educational Administration', 'Academic Dean']),
  ('Accounting', 'Tax and Audit', ARRAY['Tax Specialist']),
  ('Real Estate/Architecture', 'Construction', ARRAY['Construction Project Manager', 'Civil Engineer', 'Structural Engineer']),
  ('Real Estate/Architecture', 'Real Estate', ARRAY['Property Manager', 'Leasing Consultant']),
  ('Real Estate/Architecture', 'Architecture', ARRAY['Urban Planner', 'Landscape Architect']),
  ('Energy/Environmental', 'Energy Engineering', ARRAY['Renewable Energy Engineer', 'Energy Engineer', 'Power Systems Engineer', 'Nuclear Engineer']),
  ('Energy/Environmental', 'Environmental Engineering', ARRAY['Environmental Scientist', 'Environmental Engineer'])
) AS v(category, section, pills), unnest(v.pills) AS pill
ON CONFLICT DO NOTHING;
-- 3. The one writer -------------------------------------------------------------------------------------------------

-- Makes the tag rows of these jobs equal to what the rule says, and returns how many rows it had to write. It compares
-- first, so a second run over the same jobs writes nothing.
CREATE OR REPLACE FUNCTION public.job_function_tags_sync(p_job_ids uuid[])
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE
  v_job_id uuid[]; v_rank smallint[]; v_category text[]; v_section text[]; v_pill text[]; v_posted timestamptz[];
  v_verified boolean[]; v_source text[];
  v_deleted integer; v_written integer;
BEGIN
  WITH job AS MATERIALIZED (
    SELECT j.id, j.posted_at, j.verified, j.job_function_category AS category, j.job_function_section AS section,
           j.job_function_source AS source, lower(btrim(j.title)) AS title_key, public.job_function_words(j.title) AS words
    FROM public.jobs j
    WHERE j.id = ANY (p_job_ids) AND j.job_function_category IS NOT NULL
  ), main AS (
    -- The pill of the first function: the map's, or else the one of its own section that the title names.
    SELECT job.*, COALESCE(
      (SELECT p.pill FROM public.job_function_pill_map p WHERE p.title_key = job.title_key AND p.category = job.category),
      (SELECT min(f.pill) FROM public.job_function_pill_phrases f
        WHERE f.category = job.category AND f.section = job.section AND strpos(job.words, f.phrase) > 0)) AS pill
    FROM job
  ), want AS (
    SELECT id, 1 AS rank, category, section, pill, posted_at, verified, source FROM main
    UNION ALL
    SELECT m.id, 1 + row_number() OVER (PARTITION BY m.id ORDER BY f.category, f.section, f.pill), f.category, f.section, f.pill,
           m.posted_at, m.verified, 'rules:title-names-pill-2026-12-29.v1'
    FROM main m
    JOIN public.job_function_pill_phrases f ON strpos(m.words, f.phrase) > 0
    WHERE (f.category, f.section, f.pill) IS DISTINCT FROM (m.category, m.section, m.pill)
  )
  SELECT array_agg(id), array_agg(rank), array_agg(category), array_agg(section), array_agg(pill), array_agg(posted_at),
    array_agg(verified), array_agg(source)
  INTO v_job_id, v_rank, v_category, v_section, v_pill, v_posted, v_verified, v_source
  FROM want;

  -- Ranks above 1 that no longer hold go first, so that a function can move to another rank without meeting its own key.
  DELETE FROM public.job_function_tags t
  WHERE t.job_id = ANY (p_job_ids)
    AND NOT EXISTS (
      SELECT 1 FROM unnest(v_job_id, v_rank, v_category, v_section, v_pill) AS w(job_id, rank, category, section, pill)
      WHERE w.job_id = t.job_id AND w.rank = t.rank
        AND (t.rank = 1 OR (w.category, w.section, w.pill) IS NOT DISTINCT FROM (t.category, t.section, t.pill)));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  INSERT INTO public.job_function_tags AS t (job_id, rank, category, section, pill, posted_at, verified, source)
  SELECT * FROM unnest(v_job_id, v_rank, v_category, v_section, v_pill, v_posted, v_verified, v_source)
  ON CONFLICT (job_id, rank) DO UPDATE
    SET rule = CASE WHEN (t.category, t.section) IS NOT DISTINCT FROM (excluded.category, excluded.section) THEN t.rule END,
        category = excluded.category, section = excluded.section, pill = excluded.pill,
        posted_at = excluded.posted_at, verified = excluded.verified, source = excluded.source
    WHERE (t.category, t.section, t.pill, t.posted_at, t.verified, t.source)
          IS DISTINCT FROM (excluded.category, excluded.section, excluded.pill, excluded.posted_at, excluded.verified, excluded.source);
  GET DIAGNOSTICS v_written = ROW_COUNT;
  RETURN v_deleted + v_written;
END;
$function$;
COMMENT ON FUNCTION public.job_function_tags_sync(uuid[]) IS
  'Makes job_function_tags say what the rule says for these jobs. Returns the rows deleted plus the rows written; 0 means they were already right.';
REVOKE ALL ON FUNCTION public.job_function_tags_sync(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_tags_sync(uuid[]) TO service_role;

-- One batch of the backfill: the next p_limit jobs by id. last_id is null when there is nothing left.
CREATE OR REPLACE FUNCTION public.job_function_tags_backfill_batch(p_after uuid, p_limit integer)
RETURNS TABLE(last_id uuid, jobs_read integer, rows_written integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE
  v_ids uuid[];
BEGIN
  SELECT array_agg(b.id ORDER BY b.id) INTO v_ids
  FROM (SELECT j.id FROM public.jobs j WHERE p_after IS NULL OR j.id > p_after ORDER BY j.id LIMIT p_limit) b;
  RETURN QUERY SELECT v_ids[cardinality(v_ids)], COALESCE(cardinality(v_ids), 0),
    CASE WHEN v_ids IS NULL THEN 0 ELSE public.job_function_tags_sync(v_ids) END;
END;
$function$;
REVOKE ALL ON FUNCTION public.job_function_tags_backfill_batch(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_tags_backfill_batch(uuid, integer) TO service_role;

-- 4. The write paths ------------------------------------------------------------------------------------------------

-- The insert trigger itself (trg_job_function_tag_on_insert, 20261224f) stays; only what it runs changes.
CREATE OR REPLACE FUNCTION public.job_function_tag_on_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
BEGIN
  IF NEW.job_function_category IS NOT NULL THEN
    PERFORM public.job_function_tags_sync(ARRAY[NEW.id]);
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.job_function_tag_on_insert() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_tag_on_insert() TO service_role;

-- One trigger for the update path, under its own name: it replaces trg_job_function_tag_on_update (20261227u), which
-- knew rank 1 only. 20261227u does not have to be applied before this file, and should not be applied after it.
CREATE OR REPLACE FUNCTION public.job_function_tags_follow_job()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
BEGIN
  PERFORM public.job_function_tags_sync(ARRAY[NEW.id]);
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.job_function_tags_follow_job() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_tags_follow_job() TO service_role;

-- Skipped when none of the five values changed, so the last_seen_at traffic on jobs does not pay for it.
DROP TRIGGER IF EXISTS trg_job_function_tag_on_update ON public.jobs;
DROP TRIGGER IF EXISTS trg_job_function_tags_follow_job ON public.jobs;
CREATE TRIGGER trg_job_function_tags_follow_job
AFTER UPDATE OF job_function_category, job_function_section, title, posted_at, verified ON public.jobs
FOR EACH ROW
WHEN ((new.job_function_category IS NOT NULL OR old.job_function_category IS NOT NULL)
  AND (new.job_function_category, new.job_function_section, new.title, new.posted_at, new.verified)
      IS DISTINCT FROM (old.job_function_category, old.job_function_section, old.title, old.posted_at, old.verified))
EXECUTE FUNCTION public.job_function_tags_follow_job();

-- 5. The sheet keeps counting rank 1 until the filter reads every rank - the read-path migration, version assigned when it lands -----------------------------------

CREATE OR REPLACE FUNCTION public.job_function_facet_counts(p_category text[] DEFAULT NULL::text[], p_section text[] DEFAULT NULL::text[])
RETURNS TABLE(category text, section text, pill text, jobs bigint)
LANGUAGE sql STABLE SET search_path TO ''
AS $function$
  SELECT t.category, t.section, t.pill, count(DISTINCT t.job_id)::bigint
  FROM public.job_function_tags t
  JOIN public.jobs j ON j.id = t.job_id
  WHERE j.is_active AND t.rank = 1
    AND (p_category IS NULL OR t.category = ANY (p_category))
    AND (p_section  IS NULL OR t.section  = ANY (p_section))
  GROUP BY 1, 2, 3
  UNION ALL
  SELECT NULL::text, NULL::text, NULL::text, count(*)::bigint
  FROM public.jobs j
  WHERE j.is_active AND j.job_function_category IS NULL
    AND p_category IS NULL AND p_section IS NULL;
$function$;
REVOKE ALL ON FUNCTION public.job_function_facet_counts(text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_facet_counts(text[], text[]) TO service_role;

COMMIT;
