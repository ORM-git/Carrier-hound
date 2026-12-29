-- 20261229e_jobs_indexes_missing_from_repo.sql
--
-- Production has 48 indexes on public.jobs. The repository can recreate 24 of them.
--
-- This file adds the other 24: every one exists in production, is valid and ready, and has no
-- explicit CREATE INDEX anywhere in the repository - not in a migration, not in schema.sql or
-- schema.generated.sql, not in a script, and not inside a function body or DO block.
--
-- WHY IT MATTERS. A rebuild from history produces a jobs table with half its indexes missing,
-- and the missing half includes every index tonight's measurements were taken on: the covering
-- index the ordered pool read walks (jobs_feed_covering_idx, 166 MB), the match covering index
-- (jobs_active_match_covering_idx, 259 MB), and the unique constraint behind source dedupe
-- (idx_jobs_source_id_source_job_id_uniq_all, 119 MB, UNIQUE). None of them fails loudly. The
-- queries keep returning the right rows and take the wrong plan.
--
-- SOURCE. pg_get_indexdef as the catalog holds it, read 2026-12-29T13:49:26Z. Sizes and
-- validity are the catalog's at that time; every one was indisvalid and indisready.
--
-- TWO CHECKS ARE ALREADY DONE, one on each side:
--   - Production side (SQL lane): none of these 24 names appears in pg_proc.prosrc for any
--     non-system function, so none is created by a function body or a DO block.
--   - Repo side: a whole-tree scan (every .sql/.ts/.tsx/.js/.json/.md/.yml, classifying each
--     CREATE INDEX by whether it sits inside a $$ ... $$ body or in application code) found no
--     creation for any of them, and found no dynamic CREATE INDEX anywhere in the repo - the 62
--     dynamic DDL sites are all REINDEX or indexdef reads. So "missing from the repo" is a fact
--     here, not a grep artefact.
--
-- PLAIN `create index if not exists`, NOT `concurrently`. The migration runner wraps each file in
-- a transaction block and CREATE INDEX CONCURRENTLY cannot run inside one, so the concurrent form
-- would fail on apply and break the chain at exactly the moment this file exists for. The plain
-- form is right for two reasons that come from the situation rather than from taste: on production
-- every statement here is a no-op because the index exists and IF NOT EXISTS checks the name, and
-- on a rebuild there is no traffic to protect. It also cannot leave an INVALID index behind: an
-- interrupted plain build rolls back with the transaction.
--
-- WHAT THIS FILE GUARANTEES, AND WHAT IT DOES NOT. It guarantees the index is FUNCTIONALLY
-- IDENTICAL - same table, same access method, same key list, same INCLUDE list, same predicate,
-- and the planner treats it as the same index. It does NOT guarantee that pg_get_indexdef returns
-- this text character for character afterwards, because a predicate written two ways normalises
-- to the same predicate and what the catalog prints is a property of the server, not of the text
-- sent. The definitions below are carried as read, without tidying, and this note is here so that
-- nobody later "fixes" a normalised definition that was never wrong.
--
-- =====================================================================================
-- FOR THE PR BODY. Two steps, both with a number to compare rather than a reassurance. Neither
-- has been run; the file is unverified.
-- =====================================================================================
--
-- STEP 1, IMMEDIATELY AFTER APPLY, AND IT IS THE ONLY THING ABOUT THIS FILE THAT CAN GO WRONG
-- EXPENSIVELY. `IF NOT EXISTS` checks the NAME. If any one of the 24 names is off by a character,
-- this migration does not no-op - it builds a new index, and some of these are 100 to 259 MB. On
-- production that is a long build against the jobs table for nothing.
--
--     SELECT count(*) FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'jobs';
--     -- must be 48 before the apply, and must still be 48 after it.
--
-- If it is 49, one name did not match and the new index has to be found and dropped the same day:
--     SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'jobs'
--      ORDER BY indexname;
-- and compare that list against the 24 names in this file.
--
-- THE 24 NAMES WERE READ FROM `pg_get_indexdef` AND `pg_indexes` ON PRODUCTION ON 29 DEC 2026, so
-- the match is by construction rather than by eye: the names in this file are the names the catalog
-- returned, not names typed from a plan or a comment.
--
-- STEP 2, ON A REBUILT DATABASE. `pg_get_indexdef` for each of the 24 returns a definition whose
-- predicate and key list match these on comparison, allowing normalisation. That is the test of the
-- rebuild, and it is a different question from step 1: step 1 proves nothing was created twice on
-- production, step 2 proves a rebuild recreates the same 24.
--
-- REPRODUCE, DO NOT TIDY. Several of these predicates disagree with each other about what "active"
-- means - five are not on (is_active, status) at all: jobs_active_facet_covering_idx and
-- jobs_expiry_predicate_idx are `WHERE is_active` only, jobs_feed_order_idx is
-- `WHERE (status = 'active'::text)` only, and jobs_active_category_feed_idx,
-- jobs_active_section_feed_idx and jobs_active_title_key_category_idx are
-- `WHERE (is_active AND <col> IS NOT NULL)`. This file reproduces them as production has them. A
-- migration that quietly harmonises index predicates is a migration that changes query plans in
-- ways nobody asked for; the disagreement itself is a separate question for whoever owns expiry.
--
-- Rollback: drop each by name.
--   DROP INDEX IF EXISTS public.<name>;   -- prefer DROP INDEX CONCURRENTLY, outside a transaction,
--                                         -- on a live database
--
-- =====================================================================================
-- The 24, in catalog order. The comment above each is the catalog's size and validity.
-- =====================================================================================


-- idx_jobs_active_cat_srctype_id  |  104 MB (109510656 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS idx_jobs_active_cat_srctype_id ON public.jobs USING btree (category) INCLUDE (source_type, id) WHERE (is_active AND (status = 'active'::text));

-- idx_jobs_active_category_posted_at  |  75 MB (78438400 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS idx_jobs_active_category_posted_at ON public.jobs USING btree (category, posted_at DESC NULLS LAST, id DESC) WHERE ((status = 'active'::text) AND (is_active = true));

-- idx_jobs_active_country_id  |  29 MB (30105600 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS idx_jobs_active_country_id ON public.jobs USING btree (country_code, id) WHERE (is_active AND (status = 'active'::text) AND ((source_type IS NULL) OR (source_type <> 'jobspy'::text)));

-- idx_jobs_active_remote_posted  |  3608 kB (3694592 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS idx_jobs_active_remote_posted ON public.jobs USING btree (posted_at DESC NULLS LAST) WHERE ((is_active = true) AND (status = 'active'::text) AND (remote = true));

-- idx_jobs_cat_country_feed  |  60 MB (62488576 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS idx_jobs_cat_country_feed ON public.jobs USING btree (job_function_category, country_code, posted_at DESC NULLS LAST, id DESC) WHERE (is_active AND (status = 'active'::text));

-- idx_jobs_country_posted_id  |  43 MB (44597248 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS idx_jobs_country_posted_id ON public.jobs USING btree (country_code, posted_at DESC NULLS LAST, id DESC) WHERE (is_active AND (status = 'active'::text) AND ((source_type IS NULL) OR (source_type <> 'jobspy'::text)));

-- idx_jobs_created_at_all  |  15 MB (15360000 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS idx_jobs_created_at_all ON public.jobs USING btree (created_at DESC);

-- idx_jobs_part_time_active_posted  |  656 kB (671744 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS idx_jobs_part_time_active_posted ON public.jobs USING btree (posted_at DESC NULLS LAST) WHERE ((is_active = true) AND (status = 'active'::text) AND (job_type = 'part-time'::text));

-- idx_jobs_source_id_source_job_id_uniq_all  |  119 MB (124329984 bytes)  |  indisvalid=True  indisready=True
CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_source_id_source_job_id_uniq_all ON public.jobs USING btree (source_id, source_job_id);

-- idx_jobs_source_job_id  |  68 MB (71016448 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS idx_jobs_source_job_id ON public.jobs USING btree (source_job_id);

-- idx_jobs_title_trgm_active  |  104 MB (108789760 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS idx_jobs_title_trgm_active ON public.jobs USING gin (title gin_trgm_ops) WHERE (is_active AND (status = 'active'::text));

-- jobs_active_category_feed_idx  |  50 MB (52142080 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS jobs_active_category_feed_idx ON public.jobs USING btree (job_function_category, posted_at DESC NULLS LAST, id DESC) WHERE (is_active AND (job_function_category IS NOT NULL));

-- jobs_active_country_jobtype_lower_idx  |  81 MB (85090304 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS jobs_active_country_jobtype_lower_idx ON public.jobs USING btree (country_code, lower(job_type)) INCLUDE (category) WHERE (is_active AND (status = 'active'::text) AND ((source_type IS NULL) OR (source_type <> 'jobspy'::text)));

-- jobs_active_country_jobtype_posted_idx  |  60 MB (62685184 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS jobs_active_country_jobtype_posted_idx ON public.jobs USING btree (country_code, job_type, posted_at DESC NULLS LAST, id DESC) WHERE ((is_active = true) AND (status = 'active'::text));

-- jobs_active_country_type_posted_idx  |  39 MB (41164800 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS jobs_active_country_type_posted_idx ON public.jobs USING btree (country_code, job_type, posted_at DESC NULLS LAST, id DESC) WHERE ((status = 'active'::text) AND (is_active = true) AND ((source_type IS NULL) OR (source_type <> 'jobspy'::text)));

-- jobs_active_facet_covering_idx  |  61 MB (63741952 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS jobs_active_facet_covering_idx ON public.jobs USING btree (job_function_category, job_function_section, lower(btrim(title))) WHERE is_active;

-- jobs_active_match_covering_idx  |  259 MB (271130624 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS jobs_active_match_covering_idx ON public.jobs USING btree (verified DESC, posted_at DESC NULLS LAST, id DESC) INCLUDE (source_type, country_code, location, job_type, remote, remote_scope, title, category, salary_min) WHERE ((is_active = true) AND (status = 'active'::text));

-- jobs_active_section_feed_idx  |  37 MB (38273024 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS jobs_active_section_feed_idx ON public.jobs USING btree (job_function_section, posted_at DESC NULLS LAST, id DESC) WHERE (is_active AND (job_function_section IS NOT NULL));

-- jobs_active_title_key_category_idx  |  35 MB (36667392 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS jobs_active_title_key_category_idx ON public.jobs USING btree (lower(btrim(title)), job_function_category) WHERE (is_active AND (job_function_category IS NOT NULL));

-- jobs_expiry_predicate_idx  |  167 MB (175210496 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS jobs_expiry_predicate_idx ON public.jobs USING btree (expires_at, last_seen_at, posted_at) INCLUDE (source_id) WHERE is_active;

-- jobs_feed_covering_idx  |  166 MB (174342144 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS jobs_feed_covering_idx ON public.jobs USING btree (posted_at DESC NULLS LAST, id DESC) INCLUDE (remote_eligibility, created_at, first_seen_at, source_type, country_code, location, job_type, remote, remote_scope, title, category, salary_min) WHERE ((is_active = true) AND (status = 'active'::text));

-- jobs_feed_order_idx  |  108 MB (112779264 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS jobs_feed_order_idx ON public.jobs USING btree (verified DESC, posted_at DESC NULLS LAST, id DESC) INCLUDE (salary_min, salary_max, currency, salary_period) WHERE (status = 'active'::text);

-- jobs_job_function_facets_idx  |  31 MB (32956416 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS jobs_job_function_facets_idx ON public.jobs USING btree (job_function_category, job_function_section, lower(btrim(title))) WHERE (is_active AND (job_function_category IS NOT NULL));

-- jobs_type_country_active_idx  |  16 MB (16261120 bytes)  |  indisvalid=True  indisready=True
CREATE INDEX IF NOT EXISTS jobs_type_country_active_idx ON public.jobs USING btree (job_type, country_code) WHERE (status = 'active'::text);
