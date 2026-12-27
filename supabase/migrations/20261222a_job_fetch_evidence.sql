-- Job fetch evidence (22 Dec 2026): the table both pipelines already write, finally in migrations.
--
-- Why: public.job_fetch_evidence has existed in the database since 1 Dec 2026 and has been written by the TS
-- and Python ingest pipelines ever since, but it was only ever a proposal (docs/proposed/executable/
-- 20261201d_job_fetch_evidence.sql, marked NOT APPLIED). Nothing in supabase/migrations created it, so a
-- rebuilt or restored database would come up without the table and every evidence write would fail silently
-- into a warning. This migration is the live shape, read back on 22 Dec 2026 (information_schema.columns,
-- pg_constraint, pg_indexes, pg_class.relrowsecurity) and reproduced column for column, constraint for
-- constraint, index for index.
--
-- Every statement is idempotent, so applying it to the production database, where the table already exists,
-- changes nothing: CREATE TABLE IF NOT EXISTS, CREATE INDEX IF NOT EXISTS, CREATE OR REPLACE FUNCTION, and
-- the privilege statements are all re-runnable.
--
-- Contract: one row per board fetch attempt, append-only by privilege (no role holds UPDATE or DELETE).
--   complete / completeness_reason are the writer's verdict (src/lib/ingestion/fetchEvidence.ts), stored not
--   re-decided here. reported_total is NULL when the source stated none. finished_at >= started_at.
--   record_job_fetch_evidence(p jsonb) is the only write path: SECURITY DEFINER, service_role EXECUTE only.
--   anon and authenticated hold nothing; RLS is enabled with no policies.
-- Not dropped by this change: raw_source_snapshots and source_fetch_state, which are untouched.
--
-- Record after the owner applies it: node scripts/record-migration.cjs 20261222a_job_fetch_evidence
--
-- =============================================================================
-- ROLLBACK (commented, never executed by this migration; drops every evidence row):
--   DROP FUNCTION IF EXISTS public.record_job_fetch_evidence(jsonb);
--   DROP TABLE IF EXISTS public.job_fetch_evidence;
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.job_fetch_evidence (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version                text NOT NULL CHECK (char_length(version) BETWEEN 1 AND 64),
  source                 text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 200),
  board                  text NOT NULL CHECK (char_length(board) BETWEEN 1 AND 200),
  pipeline               text NOT NULL CHECK (pipeline IN ('ts', 'python')),
  schema_mapping_version text NOT NULL CHECK (char_length(schema_mapping_version) BETWEEN 1 AND 64),
  started_at             timestamptz NOT NULL,
  finished_at            timestamptz NOT NULL,
  pages                  jsonb NOT NULL CHECK (jsonb_typeof(pages) = 'array'),
  reported_total         integer CHECK (reported_total IS NULL OR reported_total >= 0),
  mapped_jobs            integer NOT NULL CHECK (mapped_jobs >= 0),
  complete               boolean NOT NULL,
  completeness_reason    text NOT NULL CHECK (char_length(completeness_reason) BETWEEN 1 AND 100),
  created_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (finished_at >= started_at)
);

-- Rows 80/81 ask: what did the last N complete fetches for this board say?
CREATE INDEX IF NOT EXISTS job_fetch_evidence_board_recent_idx
  ON public.job_fetch_evidence (source, board, finished_at DESC);

ALTER TABLE public.job_fetch_evidence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_fetch_evidence FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.job_fetch_evidence TO service_role;

CREATE OR REPLACE FUNCTION public.record_job_fetch_evidence(p jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.job_fetch_evidence (
    version, source, board, pipeline, schema_mapping_version,
    started_at, finished_at, pages, reported_total, mapped_jobs,
    complete, completeness_reason
  ) VALUES (
    p->>'version', p->>'source', p->>'board', p->>'pipeline', p->>'schemaMappingVersion',
    (p->>'startedAt')::timestamptz, (p->>'finishedAt')::timestamptz,
    p->'pages', (p->>'reportedTotal')::integer, (p->>'mappedJobs')::integer,
    (p->'completeness'->>'complete')::boolean, p->'completeness'->>'reason'
  ) RETURNING id INTO v_id;
  RETURN v_id;
END;
$fn$;

REVOKE EXECUTE ON FUNCTION public.record_job_fetch_evidence(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_job_fetch_evidence(jsonb) TO service_role;
