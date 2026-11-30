-- =============================================================================
-- Migration: 20261130a_raw_source_snapshots.sql   (NOT APPLIED - owner applies after approval)
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261130a_raw_source_snapshots
--
-- Checklist row 25 (first slice): immutable raw source snapshots, so parser / dedupe changes can be
-- replayed from the exact bytes a source returned.
--
-- Why a new table and not internal_ingestion.job_source_records (20261116b, also NOT APPLIED):
--   job_source_records is a mutable staging record: UNIQUE (source_id, external_job_id) keeps one row
--   per job (a changed payload cannot become a new version), status/processed_at/error_message are
--   meant to change, raw_payload is jsonb (re-ordered keys, no HTML, not byte-faithful), there is no
--   hash, byte cap or retention, and source_id is a uuid FK to a registry that is not live (the live
--   board key is text, e.g. 'greenhouse:stripe'). internal_ingestion is also hidden from PostgREST,
--   while both ingestion writers (supabase-js, Python httpx) go through PostgREST with the service
--   role. This table therefore lives in public, with every client role revoked.
--
-- Contract:
--   public.raw_source_snapshots   one row per distinct payload per (source_key, external_job_id).
--     * Immutable: a BEFORE UPDATE trigger refuses every UPDATE; no role is granted UPDATE/DELETE.
--     * Idempotent: identical bytes for the same source/job return the existing row (unique index).
--     * Versioned: changed bytes are a new row; the old row is never touched.
--     * Bounded: payload_bytes <= 1048576 (1 MiB). Writers skip larger payloads; nothing is truncated.
--     * Byte-faithful: payload bytea with sha256 + length CHECKs computed from the bytes themselves.
--     * No request material: there is no headers/cookies column; source_url may not carry userinfo or
--       credential-looking query parameters (CHECK); writers strip them first.
--     * Retention: retention_expires_at = fetched_at + p_retention_days. PROPOSED default 30 days
--       (bounded 1..180), not owner policy. Change the DEFAULT below before applying if the owner wants
--       another window; writers may also pass RAW_SOURCE_SNAPSHOT_RETENTION_DAYS.
--   record_raw_source_snapshot(...)  service_role only; the only write path.
--   purge_raw_source_snapshots(dry_run default true, batch_size default 1000)  service_role only;
--     deletes ONLY expired rows of this table, bounded per call.
--   anon / authenticated: no table or function privileges; RLS enabled with no policies.
--
-- Idempotent: safe to run twice. Rollback at the end of this file (drops all snapshots).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.raw_source_snapshots (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_key           text NOT NULL CHECK (char_length(source_key) BETWEEN 1 AND 200),
  external_job_id      text CHECK (external_job_id IS NULL OR char_length(external_job_id) BETWEEN 1 AND 200),
  ingestion_run_id     text CHECK (ingestion_run_id IS NULL OR char_length(ingestion_run_id) BETWEEN 1 AND 200),
  source_url           text NOT NULL,
  content_type         text NOT NULL,
  fetched_at           timestamptz NOT NULL,
  mapping_version      text NOT NULL CHECK (char_length(mapping_version) BETWEEN 1 AND 64),
  payload_sha256       text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  payload_bytes        integer NOT NULL CHECK (payload_bytes BETWEEN 1 AND 1048576),
  payload              bytea NOT NULL,
  retention_expires_at timestamptz NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT raw_source_snapshots_bytes_match CHECK (octet_length(payload) = payload_bytes),
  CONSTRAINT raw_source_snapshots_hash_match CHECK (payload_sha256 = encode(sha256(payload), 'hex')),
  CONSTRAINT raw_source_snapshots_retention_window
    CHECK (retention_expires_at > fetched_at AND retention_expires_at <= fetched_at + interval '180 days'),
  -- http(s) only, no userinfo, no credential-looking query parameters
  CONSTRAINT raw_source_snapshots_url_safe CHECK (
    char_length(source_url) <= 2048
    AND source_url ~* '^https?://[^/@[:space:]]+(/|$)'
    AND source_url !~* '[?&][^=&]*(key|token|secret|sig|auth|pass|session|cookie|credential|app_id)[^=&]*='
  ),
  CONSTRAINT raw_source_snapshots_content_type_safe CHECK (
    char_length(content_type) <= 200 AND content_type ~* '^[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+'
  )
);

-- Idempotency key: same bytes for the same source/job are one snapshot. A board-level payload has no
-- external_job_id and is keyed on the empty string.
CREATE UNIQUE INDEX IF NOT EXISTS raw_source_snapshots_identity
  ON public.raw_source_snapshots (source_key, (coalesce(external_job_id, '')), payload_sha256);
CREATE INDEX IF NOT EXISTS raw_source_snapshots_retention
  ON public.raw_source_snapshots (retention_expires_at);
CREATE INDEX IF NOT EXISTS raw_source_snapshots_source_fetched
  ON public.raw_source_snapshots (source_key, fetched_at DESC);

CREATE OR REPLACE FUNCTION public.raw_source_snapshots_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'raw_source_snapshots rows are immutable; insert a new snapshot instead'
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS raw_source_snapshots_no_update ON public.raw_source_snapshots;
CREATE TRIGGER raw_source_snapshots_no_update
  BEFORE UPDATE ON public.raw_source_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.raw_source_snapshots_immutable();

ALTER TABLE public.raw_source_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.raw_source_snapshots FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.raw_source_snapshots TO service_role; -- replay reads only

-- The only write path. Hash and length are computed here from the bytes, never trusted from the caller.
CREATE OR REPLACE FUNCTION public.record_raw_source_snapshot(
  p_source_key      text,
  p_source_url      text,
  p_content_type    text,
  p_fetched_at      timestamptz,
  p_mapping_version text,
  p_payload         bytea,
  p_external_job_id text DEFAULT NULL,
  p_ingestion_run_id text DEFAULT NULL,
  p_retention_days  integer DEFAULT 30   -- PROPOSED default, not owner policy (bounded 1..180)
)
RETURNS TABLE (snapshot_id uuid, sha256_hex text, payload_size integer, created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_sha text;
  v_id  uuid;
BEGIN
  IF p_retention_days IS NULL OR p_retention_days < 1 OR p_retention_days > 180 THEN
    RAISE EXCEPTION 'p_retention_days must be between 1 and 180' USING ERRCODE = '22023';
  END IF;
  IF p_payload IS NULL OR octet_length(p_payload) < 1 OR octet_length(p_payload) > 1048576 THEN
    RAISE EXCEPTION 'p_payload must be 1..1048576 bytes' USING ERRCODE = '22023';
  END IF;
  v_sha := encode(sha256(p_payload), 'hex');

  INSERT INTO public.raw_source_snapshots AS s (
    source_key, external_job_id, ingestion_run_id, source_url, content_type, fetched_at,
    mapping_version, payload_sha256, payload_bytes, payload, retention_expires_at
  ) VALUES (
    p_source_key, p_external_job_id, p_ingestion_run_id, p_source_url, p_content_type, p_fetched_at,
    p_mapping_version, v_sha, octet_length(p_payload), p_payload,
    p_fetched_at + make_interval(days => p_retention_days)
  )
  ON CONFLICT (source_key, (coalesce(external_job_id, '')), payload_sha256) DO NOTHING
  RETURNING s.id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN QUERY SELECT v_id, v_sha, octet_length(p_payload), true;
    RETURN;
  END IF;
  RETURN QUERY
    SELECT s.id, s.payload_sha256, s.payload_bytes, false
    FROM public.raw_source_snapshots s
    WHERE s.source_key = p_source_key
      AND coalesce(s.external_job_id, '') = coalesce(p_external_job_id, '')
      AND s.payload_sha256 = v_sha;
END;
$$;

-- Deletes ONLY expired rows of public.raw_source_snapshots, at most batch_size per call.
-- dry_run defaults to true (and NULL is treated as dry run), matching purge_operational_logs.
CREATE OR REPLACE FUNCTION public.purge_raw_source_snapshots(dry_run boolean DEFAULT true, batch_size integer DEFAULT 1000)
RETURNS TABLE (cutoff timestamptz, rows_matched bigint, rows_deleted bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_now     timestamptz := now();
  v_matched bigint;
  v_deleted bigint := 0;
BEGIN
  IF batch_size IS NULL OR batch_size < 1 OR batch_size > 5000 THEN
    RAISE EXCEPTION 'batch_size must be between 1 and 5000' USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO v_matched FROM public.raw_source_snapshots WHERE retention_expires_at <= v_now;
  IF NOT coalesce(dry_run, true) THEN
    WITH doomed AS (
      SELECT id FROM public.raw_source_snapshots
      WHERE retention_expires_at <= v_now
      ORDER BY retention_expires_at
      LIMIT batch_size
    )
    DELETE FROM public.raw_source_snapshots s USING doomed WHERE s.id = doomed.id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
  END IF;
  RETURN QUERY SELECT v_now, v_matched, v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.raw_source_snapshots_immutable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_raw_source_snapshot(text, text, text, timestamptz, text, bytea, text, text, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purge_raw_source_snapshots(boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_raw_source_snapshot(text, text, text, timestamptz, text, bytea, text, text, integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.purge_raw_source_snapshots(boolean, integer) TO service_role;

COMMENT ON TABLE public.raw_source_snapshots IS
  'Row 25: immutable raw source payloads for parser/dedupe replay. Service role only. Proposed retention 30 days (not owner policy). See docs/raw-source-snapshots.md.';

-- =============================================================================
-- ROLLBACK (owner, manual). Irreversible: drops every stored snapshot.
--   DROP FUNCTION IF EXISTS public.purge_raw_source_snapshots(boolean, integer);
--   DROP FUNCTION IF EXISTS public.record_raw_source_snapshot(text, text, text, timestamptz, text, bytea, text, text, integer);
--   DROP TABLE IF EXISTS public.raw_source_snapshots;   -- also drops its trigger and indexes
--   DROP FUNCTION IF EXISTS public.raw_source_snapshots_immutable();
-- =============================================================================
