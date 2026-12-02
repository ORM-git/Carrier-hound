-- =============================================================================
-- Migration: 20261202b_backfill_progress_rls.sql   (NOT APPLIED - owner applies after approval)
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261202b_backfill_progress_rls
--
-- Audit pass 1: the only two public tables that no migration enables RLS on.
--   public.repair_645_backfill_progress             (20261116f) no RLS and no REVOKE: Supabase default
--     grants leave it readable AND writable with the public anon key.
--   public.canonical_dedupe_hash_backfill_progress  (20261121a) grants already revoked; RLS missing.
--
-- No policies on purpose: anon and authenticated get nothing. service_role (BYPASSRLS) and the table
-- owner, who runs the backfill procedures, are unaffected, so FORCE ROW LEVEL SECURITY is not used.
--
-- Idempotent: safe to run twice; a table that does not exist is skipped. Run as the table owner.
--
-- Verification (every existing table: rls true, all four privileges false, policies 0):
--   SELECT c.relname, c.relrowsecurity AS rls,
--          has_table_privilege('anon', c.oid, 'SELECT') AS anon_read,
--          has_table_privilege('anon', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE') AS anon_write,
--          has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_read,
--          has_table_privilege('authenticated', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE') AS auth_write,
--          (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
--   FROM pg_class c
--   WHERE c.relnamespace = 'public'::regnamespace
--     AND c.relname IN ('repair_645_backfill_progress', 'canonical_dedupe_hash_backfill_progress');
-- =============================================================================

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['repair_645_backfill_progress', 'canonical_dedupe_hash_backfill_progress'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    END IF;
  END LOOP;
END $$;

-- =============================================================================
-- ROLLBACK (owner, manual; the revoked grants are not restored on purpose):
--   ALTER TABLE IF EXISTS public.repair_645_backfill_progress DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE IF EXISTS public.canonical_dedupe_hash_backfill_progress DISABLE ROW LEVEL SECURITY;
-- =============================================================================
