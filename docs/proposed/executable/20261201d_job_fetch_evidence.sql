-- =============================================================================
-- Migration: 20261201d_job_fetch_evidence.sql   (APPLIED - recorded as supabase/migrations/20261222a_job_fetch_evidence.sql, 22 Dec 2026)
-- The applied copy is the migration file. This file stays as the proposal of record, and the two define the same table:
-- scripts/test-job-fetch-evidence-schema.ts fails if they drift apart. Recorded against the live database with
--   node scripts/record-migration.cjs 20261222a_job_fetch_evidence
--
-- Checklist row 78 (persistence slice): one durable row per board fetch, shared by the TS and
-- Python pipelines, carrying the fetch-evidence-v1 contract merged in src/lib/ingestion/fetchEvidence.ts (#932).
-- Row 80 (guarded N-miss expiry) and row 81 (adaptive cadence) read this table; expiry must never
-- run on a fetch whose evidence says "incomplete".
--
-- Why public and not internal_ingestion (20261116b, NOT APPLIED): both writers (supabase-js,
-- Python httpx) go through PostgREST with the service role; internal_ingestion is hidden from
-- PostgREST. Same reasoning as 20261130a_raw_source_snapshots.sql.
--
-- Contract:
--   public.job_fetch_evidence   one row per board fetch attempt.
--     * Append-only by privilege: no role is granted UPDATE or DELETE.
--     * complete / completeness_reason are the writer's evaluated verdict (fetchEvidence.ts);
--       this table stores it, it does not re-decide it.
--     * pages is the raw PageAttempt[] jsonb; jsonb_typeof = array enforced.
--     * reported_total is NULL when the source reported none; mapped_jobs >= 0.
--     * finished_at >= started_at enforced.
--   record_job_fetch_evidence(p jsonb)  service_role only; the only write path. SECURITY DEFINER,
--     validates via the column CHECKs; invalid payloads fail the insert and nothing is written.
--   anon / authenticated: no table or function privileges; RLS enabled with no policies.
--   service_role: SELECT on the table (rows 80/81 read it), EXECUTE on the function (writes).
--
-- Idempotent: safe to run twice. Rollback at the end of this file.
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

-- =============================================================================
-- Rollback (drops every evidence row):
--   DROP FUNCTION IF EXISTS public.record_job_fetch_evidence(jsonb);
--   DROP TABLE IF EXISTS public.job_fetch_evidence;
-- =============================================================================
