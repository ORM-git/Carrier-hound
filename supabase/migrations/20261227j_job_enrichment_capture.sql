-- 20261227j_job_enrichment_capture.sql
--
-- Brings public.job_enrichment and the view public.job_enrichment_queue into the migrations. Both are in production and
-- neither had a file here (row 401).
--
-- WHY A VIEW IS ADDED TO THIS DIRECTORY. It is not a new view. Production has it, and scripts/enrich-worker.ts reads it
-- when candidate_extraction_rows is not there. It was made by scripts/enrichment/migrations/20261212a_job_enrichment.sql
-- on the branch cm/enrichment-worker (PR 1906), which never merged, so a database that is built from this directory did
-- not have it. The table is here because the view reads it.
--
-- On production this creates nothing: each object is made only when it is absent, and an existing view is not replaced.
-- The revokes repeat what the branch file did. They can only close access.
--
-- The view reads three columns of public.jobs that production has and no migration creates: experience_years_min,
-- experience_years_max and seniority_level. Where one is absent, this file makes the table, says so, and leaves the view
-- out. It does not add them: scripts/ingest.ts takes seniority_level as the sign that five columns are there, so a file
-- that adds that one alone makes every job write fail. PR 3609 holds the years pair.
--
-- The text is the branch file's own, but digest() is named in the schema that pgcrypto is really in.
-- sql/extraction_queue.sql holds a reading of the live view from 22 Dec 2026, and the two agree. BEFORE this file is
-- merged, run supabase/scripts/view-reconciliation.sql and compare the definition it prints. The branch file's two
-- indexes and its enrichment_runs table are not here: no view needs them.
--
-- Record after the comparison: node scripts/record-migration.cjs 20261227j_job_enrichment_capture

CREATE TABLE IF NOT EXISTS public.job_enrichment (
  job_id          uuid        NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
  field_group     text        NOT NULL DEFAULT 'job_core',
  body_hash       text        NOT NULL,
  prompt_version  text        NOT NULL,
  model           text        NOT NULL,
  status          text        NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','ok','failed','parked','skipped')),
  attempts        smallint    NOT NULL DEFAULT 0,
  last_error      text,
  output          jsonb,
  evidence        jsonb,
  rejected        jsonb,
  tokens_in       integer     NOT NULL DEFAULT 0,
  tokens_out      integer     NOT NULL DEFAULT 0,
  cost_usd        numeric(12,6) NOT NULL DEFAULT 0,
  run_id          text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, field_group)
);

ALTER TABLE public.job_enrichment ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.job_enrichment FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.job_enrichment TO service_role;

DO $capture$
DECLARE
  v_pgcrypto text;
BEGIN
  IF to_regclass('public.job_enrichment_queue') IS NULL THEN
    IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'jobs'
          AND column_name IN ('experience_years_min', 'experience_years_max', 'seniority_level')) < 3 THEN
      RAISE NOTICE 'job_enrichment_queue not created: public.jobs lacks experience_years_min, experience_years_max or seniority_level';
      RETURN;
    END IF;
    -- digest() is named in the schema that pgcrypto is really in. CREATE EXTENSION IF NOT EXISTS does nothing where the
    -- extension is there, whatever schema it is asked for, and 20261116b installs it in public.
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
    SELECT extnamespace::regnamespace::text INTO v_pgcrypto FROM pg_extension WHERE extname = 'pgcrypto';
    EXECUTE replace($view$
      CREATE VIEW public.job_enrichment_queue AS
      select b.job_id,
             b.body_text,
             b.missing_count,
             b.first_seen_at
      from (
        select j.id as job_id,
               coalesce(nullif(btrim(d.description_text), ''), nullif(btrim(j.description), '')) as body_text,
               j.first_seen_at,
               ((j.salary_min is null)::int
                + ((j.experience_years_min is null and j.experience_years_max is null))::int
                + ((j.seniority_level is null or btrim(j.seniority_level) = ''))::int) as missing_count
        from public.jobs j
        left join public.job_descriptions d on d.job_id = j.id
        where j.is_active
      ) b
      left join public.job_enrichment e
             on e.job_id = b.job_id and e.field_group = 'job_core'
      where b.body_text is not null
        and length(b.body_text) >= 200
        and (
          e.job_id is null
          or (e.status in ('pending','failed') and e.attempts < 3)
          or (e.status = 'ok' and e.body_hash <> encode(pgcrypto_schema.digest(b.body_text, 'sha256'), 'hex'))
        )
    $view$, 'pgcrypto_schema', v_pgcrypto);
  END IF;
  REVOKE ALL ON TABLE public.job_enrichment_queue FROM PUBLIC, anon, authenticated;
  GRANT SELECT ON TABLE public.job_enrichment_queue TO service_role;
END
$capture$;

-- ROLLBACK: on production there is nothing to undo, because nothing was created. On a database that this file built:
--   DROP VIEW IF EXISTS public.job_enrichment_queue;
--   DROP TABLE IF EXISTS public.job_enrichment;
