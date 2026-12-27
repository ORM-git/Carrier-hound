-- ==============================================================================
-- Migration: 20261206j_admin_runtime_controls.sql
-- Description: Admin-editable AI runtime controls (kill switch, daily token cap, max concurrency).
--   Live code reads this table with a 30s cache and an 800ms timeout. Any problem falls back to the
--   environment values. The table can only tighten limits (effective = min(env, table)) and can
--   only add a disable. With no rows, or no table, behavior is unchanged.
-- Security: RLS on, no anon/authenticated policies, privileges for service_role only.
-- PRE:    select to_regclass('public.admin_runtime_controls');   -- expect null
-- VERIFY: select to_regclass('public.admin_runtime_controls');   -- non-null
--         select has_table_privilege('authenticated','public.admin_runtime_controls','select');  -- false
--         select has_table_privilege('service_role','public.admin_runtime_controls','select');   -- true
--         select relrowsecurity from pg_class where oid = 'public.admin_runtime_controls'::regclass;  -- true
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.admin_runtime_controls (
  key text PRIMARY KEY CHECK (key IN ('ai_disabled', 'ai_daily_token_cap', 'ai_max_concurrency')),
  value jsonb NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_runtime_controls ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_runtime_controls FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.admin_runtime_controls TO service_role;

-- ROLLBACK (live code then falls back to env values by itself):
-- DROP TABLE IF EXISTS public.admin_runtime_controls;
