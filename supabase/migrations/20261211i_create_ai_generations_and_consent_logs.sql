-- ============================================================================
-- Migration: 20261211i_create_ai_generations_and_consent_logs.sql
-- Purpose:   Two tables that application code reads and that no migration creates:
--            public.ai_generations (admin AI-usage panel) and public.consent_logs
--            (admin user-detail consent section).
--
--            Scope is deliberately this narrow. These two tables earn their place
--            because their readers name real columns and because
--            src/lib/admin/adminOps.ts:122 currently throws "ai_generations table is
--            missing" on an admin page. They do not make the feature exist: nothing
--            in the repo writes either table, and production has no function that
--            does. An empty table that renders as empty is honest; a throw is not.
--
--            Not included, on purpose:
--              user_consents, user_roles, ai_usage_ledger, search_alerts,
--              job_applications - the delete and export paths already tolerate
--              their absence (42P01 / PGRST205 are treated as ignorable), and a
--              table with only user_id and deleted_at would look like a built
--              feature without being one.
--              compensation_log - its reader is fail-open and its own header says
--              it is not wired into a live flow.
--              job_postings, internal_ingestion, the seven enums - the duplicate
--              job model, which is a separate repo-shape decision.
--
-- Effect:    Two new tables, their indexes, a check constraint, RLS on, and grants
--            reduced to service_role. No data change. No drops. No foreign keys
--            into tables that nothing writes (both FKs point at auth.users, which
--            exists and is populated).
--
-- Locking:   Creating empty tables and their indexes takes no meaningful lock.
--            Nothing here scans or rewrites an existing table.
--
-- Retention: ON DELETE CASCADE on both tables is deliberate, not an accident. A
--            consent row that outlives the account would be a record we are then
--            obliged to defend keeping, and it holds an IP address and a user agent
--            from a person who asked us to delete them. Proving consent for someone
--            who no longer exists is worth less than not holding their address after
--            they asked us to stop. If retention ever becomes a real requirement it
--            is a policy decision with a legal owner, not a schema tweak.
--
-- Rollback:  see the commented block at the end.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. public.ai_generations
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_generations (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  feature            text NOT NULL,
  prompt_tokens      integer DEFAULT 0 NOT NULL,
  completion_tokens  integer DEFAULT 0 NOT NULL,
  total_tokens       integer DEFAULT 0 NOT NULL,
  model              text NOT NULL,
  provider           text DEFAULT 'google' NOT NULL,
  latency_ms         integer,
  status             text DEFAULT 'completed' NOT NULL,
  error_message      text,
  metadata           jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_at         timestamptz DEFAULT now() NOT NULL,
  deleted_at         timestamptz
);

-- Guarded so a table that already existed without the check still gets it.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.ai_generations'::regclass
      AND conname = 'ai_generations_tokens_non_negative'
  ) THEN
    ALTER TABLE public.ai_generations
      ADD CONSTRAINT ai_generations_tokens_non_negative
      CHECK (prompt_tokens >= 0 AND completion_tokens >= 0 AND total_tokens >= 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_ai_generations_user_created
  ON public.ai_generations (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_generations_feature_created
  ON public.ai_generations (feature, created_at DESC);

-- ----------------------------------------------------------------------------
-- 2. public.consent_logs
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.consent_logs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  session_id      text,
  consent_type    text NOT NULL,
  granted         boolean NOT NULL,
  policy_version  text DEFAULT '2026-v1' NOT NULL,
  ip_address      text,
  user_agent      text,
  metadata        jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_at      timestamptz DEFAULT now() NOT NULL,
  deleted_at      timestamptz
);

CREATE INDEX IF NOT EXISTS idx_consent_logs_user_id
  ON public.consent_logs (user_id);
CREATE INDEX IF NOT EXISTS idx_consent_logs_session_id
  ON public.consent_logs (session_id)
  WHERE session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_consent_logs_created_at
  ON public.consent_logs (created_at DESC);

-- ----------------------------------------------------------------------------
-- 3. Row level security and grants
--
-- Both readers are the admin client (service_role), so neither table needs a
-- policy: service_role bypasses RLS, and with RLS on and no policy every other
-- role gets nothing. That is the right shape for token accounting and for a
-- consent audit trail. Do not add a "read your own rows" policy without a reader
-- that uses the user's own session; there is none today.
--
-- Supabase's default privileges grant anon and authenticated on new tables, so
-- they are revoked explicitly rather than assumed absent.
-- ----------------------------------------------------------------------------
ALTER TABLE public.ai_generations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consent_logs   ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.ai_generations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.consent_logs   FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.ai_generations TO service_role;
GRANT ALL ON TABLE public.consent_logs   TO service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--
--   drop table if exists public.ai_generations;
--   drop table if exists public.consent_logs;
--
-- Both are empty on arrival and nothing in the repo writes them, so the rollback
-- discards no data.
-- ============================================================================
