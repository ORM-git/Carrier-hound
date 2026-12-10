-- ==============================================================================
-- Migration: 20261210b_admin_flag_overrides.sql
-- Description: Admin runtime overrides for a fixed allowlist of platform switches (pause the public jobs API,
--   signups, onboarding or ingestion; turn off the public edge cache). Live code reads this table with a 30s
--   cache and an 800ms timeout, and ANY problem (no table, network, bad row) means no override, so the
--   environment value applies exactly as today. Only flags on the code allowlist are honoured, and an environment
--   value of true is a hard kill that no row can cancel (a row can only pause or unpause when the env value is false).
-- Security: RLS on, no anon/authenticated policies, privileges for service_role only.
-- PRE:    select to_regclass('public.admin_flag_overrides');   -- expect null
-- VERIFY: select to_regclass('public.admin_flag_overrides');   -- non-null
--         select has_table_privilege('authenticated','public.admin_flag_overrides','select');  -- false
--         select has_table_privilege('service_role','public.admin_flag_overrides','select');   -- true
--         select relrowsecurity from pg_class where oid = 'public.admin_flag_overrides'::regclass;  -- true
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.admin_flag_overrides (
  flag       text PRIMARY KEY CHECK (flag ~ '^[A-Z][A-Z0-9_]{2,63}$'),
  enabled    boolean NOT NULL,
  reason     text CHECK (reason IS NULL OR char_length(reason) <= 300),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_flag_overrides ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_flag_overrides FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.admin_flag_overrides TO service_role;

-- ROLLBACK (every switch then returns to its environment value by itself):
-- DROP TABLE IF EXISTS public.admin_flag_overrides;
