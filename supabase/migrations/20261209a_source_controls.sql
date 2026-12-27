-- ==============================================================================
-- Migration: 20261209a_source_controls.sql
-- Description: Admin pause/resume for job sources (ATS types). Ingest reads the paused rows at run start
--   and skips those source types. Any read problem (or no table) means nothing is paused.
-- Security: RLS on, no anon/authenticated policies, privileges for service_role only.
-- PRE:    select to_regclass('public.source_controls');   -- expect null
-- VERIFY: select to_regclass('public.source_controls');   -- non-null
--         select has_table_privilege('authenticated','public.source_controls','select');  -- false
--         select has_table_privilege('service_role','public.source_controls','select');   -- true
--         select relrowsecurity from pg_class where oid = 'public.source_controls'::regclass;  -- true
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.source_controls (
  ats_type   text PRIMARY KEY CHECK (ats_type ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  paused     boolean NOT NULL DEFAULT false,
  reason     text CHECK (reason IS NULL OR char_length(reason) <= 300),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.source_controls ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.source_controls FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.source_controls TO service_role;

-- ROLLBACK (ingest then runs every source again by itself):
-- DROP TABLE IF EXISTS public.source_controls;
