-- =============================================================================
-- Migration: 20261201h_job_seen_batch.sql   (NOT APPLIED - owner applies after approval)
-- Requires: 20261201d (job_fetch_evidence) and 20261201f (job_lifecycle_events) applied first.
-- Record after applying: node scripts/record-migration.cjs 20261201h_job_seen_batch
--
-- Checklist row 35, recurring "seen" events: one row per job per COMPLETE fetch, written in bounded
-- batches. DB-enforced linkage and idempotency:
--   * job_lifecycle_events.fetch_id: the evidence row behind a seen event. A seen row without a
--     fetch_id is rejected by CHECK.
--   * unique (job_id, fetch_id) for seen rows: a retried batch cannot create duplicates.
--   * record_job_seen_batch(p jsonb) {fetchId, at, jobIds[]}:
--       - the evidence row must exist and have complete = true, else it raises (no event without evidence);
--       - at most 500 job ids per call, else it raises;
--       - only jobs that exist and whose jobs.source equals the evidence source are written; the rest are
--         counted as rejected, never silently dropped. Board is NOT checked here (jobs has no board column
--         this function can rely on); that is a documented limit.
--       - returns {requested, input_duplicates, inserted, duplicate, rejected}; the invariant is
--         requested = input_duplicates + inserted + duplicate + rejected.
-- LIMIT: the DB does NOT enforce fetch membership. It accepts any existing job of the same source, even one
-- absent from the fetch. Membership is derived by the caller (src/lib/ingestion/seenMembership.ts) from the exact fetch.
-- This function never changes the evidence row: fetch completeness stays the fetch's own truth.
-- RETENTION of seen rows is NOT decided here (append-only table, volume ~ jobs x complete fetches). Owner decision.
-- Idempotent. Rollback at the end.
-- =============================================================================

ALTER TABLE public.job_lifecycle_events ADD COLUMN IF NOT EXISTS fetch_id uuid;

DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'job_lifecycle_events_seen_needs_fetch_id'
                 AND conrelid = 'public.job_lifecycle_events'::regclass) THEN
    ALTER TABLE public.job_lifecycle_events
      ADD CONSTRAINT job_lifecycle_events_seen_needs_fetch_id CHECK (kind <> 'seen' OR fetch_id IS NOT NULL) NOT VALID;
  END IF;
END
$do$;
ALTER TABLE public.job_lifecycle_events VALIDATE CONSTRAINT job_lifecycle_events_seen_needs_fetch_id;

CREATE UNIQUE INDEX IF NOT EXISTS job_lifecycle_events_seen_once
  ON public.job_lifecycle_events (job_id, fetch_id) WHERE kind = 'seen';

CREATE OR REPLACE FUNCTION public.record_job_seen_batch(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_fetch   uuid := (p->>'fetchId')::uuid;
  v_at      timestamptz := (p->>'at')::timestamptz;
  v_source  text;
  v_complete boolean;
  v_ids     uuid[];
  v_requested int;
  v_unique  int;
  v_valid   int;
  v_inserted int;
BEGIN
  SELECT source, complete INTO v_source, v_complete FROM public.job_fetch_evidence WHERE id = v_fetch;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown evidence fetch id'; END IF;
  IF v_complete IS NOT TRUE THEN RAISE EXCEPTION 'evidence fetch is not complete; no seen events'; END IF;
  v_ids := ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(COALESCE(p->'jobIds', '[]'::jsonb)) AS t(x));
  v_requested := COALESCE(cardinality(v_ids), 0);
  IF v_requested > 500 THEN RAISE EXCEPTION 'batch too large (max 500)'; END IF;
  SELECT count(DISTINCT x) INTO v_unique FROM unnest(v_ids) AS u(x);
  SELECT count(*) INTO v_valid FROM public.jobs j WHERE j.id IN (SELECT DISTINCT x FROM unnest(v_ids) AS u(x)) AND j.source = v_source;
  WITH ins AS (
    INSERT INTO public.job_lifecycle_events (version, job_id, kind, at, evidence_fetch_ids, fetch_id, note)
    SELECT 'lifecycle-events-v1', j.id, 'seen', v_at, ARRAY[v_fetch], v_fetch, NULL
    FROM public.jobs j
    WHERE j.id IN (SELECT DISTINCT x FROM unnest(v_ids) AS u(x)) AND j.source = v_source
    ON CONFLICT (job_id, fetch_id) WHERE kind = 'seen' DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_inserted FROM ins;
  RETURN jsonb_build_object(
    'requested', v_requested,
    'input_duplicates', v_requested - v_unique,
    'inserted', v_inserted,
    'duplicate', v_valid - v_inserted,
    'rejected', v_unique - v_valid
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.record_job_seen_batch(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_job_seen_batch(jsonb) TO service_role;

-- ---- Persisted per-fetch seen-set completeness (row 35, QA blocker) ----
-- A reader of job_lifecycle_events (row 80 guarded expiry) must be able to tell a full seen set from a capped,
-- failed or partly rejected one. One summary row per evidence fetch. seen_set_complete is COMPUTED IN THE DB,
-- never taken from the caller, and is true only when ALL hold:
--   evidence.complete AND evidence.completeness_reason = 'all_pages_ok_total_matches' (provider-proven total; a
--   single_response_source fetch such as Ashby/Lever can NEVER set it) AND skipped_cap = 0 AND skipped_no_evidence = 0 AND rejected = 0 AND failed = 0
--   AND unattributed = 0 AND the persisted count of seen events for this fetch_id = evidence.mapped_jobs.
-- Fetch completeness stays the evidence row's own truth; this row never changes it.
-- Append-only: the FIRST summary per fetch wins (conflict does nothing), so a later retry cannot flip a recorded
-- incomplete set to complete; that is conservative for expiry. Callers write the summary once, after all batches.
CREATE TABLE IF NOT EXISTS public.job_seen_set_summaries (
  fetch_id            uuid PRIMARY KEY REFERENCES public.job_fetch_evidence(id),
  version             text NOT NULL DEFAULT 'seen-set-summary-v1',
  requested           integer NOT NULL CHECK (requested >= 0),
  unattributed        integer NOT NULL CHECK (unattributed >= 0),
  skipped_cap         integer NOT NULL CHECK (skipped_cap >= 0),
  skipped_no_evidence integer NOT NULL CHECK (skipped_no_evidence >= 0),
  inserted            integer NOT NULL CHECK (inserted >= 0),
  duplicate           integer NOT NULL CHECK (duplicate >= 0),
  rejected            integer NOT NULL CHECK (rejected >= 0),
  failed              integer NOT NULL CHECK (failed >= 0),
  seen_events_persisted integer NOT NULL CHECK (seen_events_persisted >= 0),
  seen_set_complete   boolean NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.job_seen_set_summaries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_seen_set_summaries FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.job_seen_set_summaries TO service_role;

CREATE OR REPLACE FUNCTION public.record_job_seen_set_summary(p jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_fetch uuid := (p->>'fetchId')::uuid;
  v_complete boolean; v_reason text; v_mapped int; v_persisted int; v_ok boolean;
  v_req int := (p->>'requested')::int;  v_un int := (p->>'unattributed')::int;
  v_cap int := (p->>'skippedCap')::int; v_ne int := (p->>'skippedNoEvidence')::int;
  v_ins int := (p->>'inserted')::int;   v_dup int := (p->>'duplicate')::int;
  v_rej int := (p->>'rejected')::int;   v_fail int := (p->>'failed')::int;
BEGIN
  SELECT complete, completeness_reason, mapped_jobs INTO v_complete, v_reason, v_mapped FROM public.job_fetch_evidence WHERE id = v_fetch;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown evidence fetch id'; END IF;
  SELECT count(*) INTO v_persisted FROM public.job_lifecycle_events WHERE kind = 'seen' AND fetch_id = v_fetch;
  v_ok := v_complete AND v_reason = 'all_pages_ok_total_matches' AND v_cap = 0 AND v_ne = 0 AND v_rej = 0 AND v_fail = 0 AND v_un = 0 AND v_persisted = v_mapped;
  INSERT INTO public.job_seen_set_summaries
    (fetch_id, requested, unattributed, skipped_cap, skipped_no_evidence, inserted, duplicate, rejected, failed, seen_events_persisted, seen_set_complete)
  VALUES (v_fetch, v_req, v_un, v_cap, v_ne, v_ins, v_dup, v_rej, v_fail, v_persisted, v_ok)
  ON CONFLICT (fetch_id) DO NOTHING;
  RETURN (SELECT seen_set_complete FROM public.job_seen_set_summaries WHERE fetch_id = v_fetch);
END;
$fn$;
REVOKE ALL ON FUNCTION public.record_job_seen_set_summary(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_job_seen_set_summary(jsonb) TO service_role;

-- ---- VERIFY (read-only) ----
-- SELECT proname FROM pg_proc WHERE proname = 'record_job_seen_batch';          -- 1 row
-- SELECT count(*) FROM public.job_lifecycle_events WHERE kind = 'seen';          -- 0 right after applying
-- ---- ROLLBACK ----
-- DROP FUNCTION IF EXISTS public.record_job_seen_set_summary(jsonb);
-- DROP TABLE IF EXISTS public.job_seen_set_summaries;
-- DROP FUNCTION IF EXISTS public.record_job_seen_batch(jsonb);
-- DROP INDEX IF EXISTS public.job_lifecycle_events_seen_once;
-- ALTER TABLE public.job_lifecycle_events DROP CONSTRAINT IF EXISTS job_lifecycle_events_seen_needs_fetch_id;
-- ALTER TABLE public.job_lifecycle_events DROP COLUMN IF EXISTS fetch_id;
