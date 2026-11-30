-- =============================================================================
-- Migration: 20261201f_job_lifecycle_events.sql   (NOT APPLIED - owner applies after approval)
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261201f_job_lifecycle_events
--
-- Checklist row 35: explicit repost/deletion audit history. One row per lifecycle event
-- (lifecycle-events-v1, src/lib/ingestion/lifecycleEvents.ts). "Was this job deleted, when,
-- why, on what evidence" becomes a SELECT, not an inference.
--
-- Contract:
--   public.job_lifecycle_events   append-only by TRIGGER: BEFORE UPDATE/DELETE and BEFORE
--     TRUNCATE triggers raise for EVERY role. This is tamper-evidence, not immutability:
--     the table owner can bypass it (drop the triggers or disable them); treat that as an
--     owner-only escape hatch, and prefer the row 38-style backup-then-change pattern instead.
--     * kind IN ('seen','expired','reposted','reactivated','deleted').
--     * an 'expired' row must name its evidence fetch ids (cardinality > 0).
--     * a 'deleted' row must name an actor; no other kind may carry one.
--     * evidence_fetch_ids references job_fetch_evidence (20261201d) logically, not by FK:
--       evidence rows must never block or cascade into lifecycle history.
--     * retried record_job_lifecycle_event calls insert DUPLICATE rows (there is no
--       idempotency key); readers dedupe, or a later slice adds a unique natural key.
--   record_job_lifecycle_event(p jsonb)  service_role only; the only write path
--     (SECURITY DEFINER, inserts as owner, so the SELECT-only grant is enough).
--   anon / authenticated / service_role: ALL revoked on the table; service_role gets SELECT back.
--   RLS enabled with no policies.
--
-- Idempotent: safe to run twice. Rollback at the end of this file (drops all event rows).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.job_lifecycle_events (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version             text NOT NULL CHECK (char_length(version) BETWEEN 1 AND 64),
  job_id              uuid NOT NULL,
  kind                text NOT NULL CHECK (kind IN ('seen', 'expired', 'reposted', 'reactivated', 'deleted')),
  at                  timestamptz NOT NULL,
  evidence_fetch_ids  uuid[] NOT NULL DEFAULT '{}',
  actor               text CHECK (actor IS NULL OR char_length(actor) BETWEEN 1 AND 200),
  note                text CHECK (note IS NULL OR char_length(note) <= 500),
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'expired' OR cardinality(evidence_fetch_ids) > 0),
  CHECK ((kind = 'deleted') = (actor IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS job_lifecycle_events_job_idx ON public.job_lifecycle_events (job_id, at DESC);

ALTER TABLE public.job_lifecycle_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_lifecycle_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.job_lifecycle_events TO service_role;

-- Append-only enforcement for every role (the table owner can bypass; see header).
CREATE OR REPLACE FUNCTION public.job_lifecycle_events_no_modify() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION 'job_lifecycle_events is append-only: % is not allowed', TG_OP;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_job_lifecycle_events_no_update_delete ON public.job_lifecycle_events;
CREATE TRIGGER trg_job_lifecycle_events_no_update_delete
  BEFORE UPDATE OR DELETE ON public.job_lifecycle_events
  FOR EACH ROW EXECUTE FUNCTION public.job_lifecycle_events_no_modify();

DROP TRIGGER IF EXISTS trg_job_lifecycle_events_no_truncate ON public.job_lifecycle_events;
CREATE TRIGGER trg_job_lifecycle_events_no_truncate
  BEFORE TRUNCATE ON public.job_lifecycle_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.job_lifecycle_events_no_modify();

CREATE OR REPLACE FUNCTION public.record_job_lifecycle_event(p jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.job_lifecycle_events (version, job_id, kind, at, evidence_fetch_ids, actor, note)
  VALUES (
    p->>'version', (p->>'jobId')::uuid, p->>'kind', (p->>'at')::timestamptz,
    COALESCE((SELECT array_agg(x::uuid) FROM jsonb_array_elements_text(COALESCE(p->'evidenceFetchIds', '[]'::jsonb)) AS t(x)), '{}'::uuid[]),
    p->>'actor', p->>'note'
  ) RETURNING id INTO v_id;
  RETURN v_id;
END;
$fn$;

REVOKE ALL ON FUNCTION public.record_job_lifecycle_event(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_job_lifecycle_event(jsonb) TO service_role;

-- =============================================================================
-- Rollback (drops every event row):
--   DROP TRIGGER IF EXISTS trg_job_lifecycle_events_no_update_delete ON public.job_lifecycle_events;
--   DROP TRIGGER IF EXISTS trg_job_lifecycle_events_no_truncate ON public.job_lifecycle_events;
--   DROP FUNCTION IF EXISTS public.job_lifecycle_events_no_modify();
--   DROP FUNCTION IF EXISTS public.record_job_lifecycle_event(jsonb);
--   DROP TABLE IF EXISTS public.job_lifecycle_events;
-- =============================================================================
