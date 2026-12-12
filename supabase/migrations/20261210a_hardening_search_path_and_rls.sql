-- ==============================================================================
-- Migration: 20261210a_hardening_search_path_and_rls.sql
-- Description: Two hardening changes, neither of them a fix for a live exposure.
--   1. Pin search_path on public.fulfil_payment_order(text, uuid, text). It is the only
--      SECURITY DEFINER function of the 37 in this schema without a pinned search_path.
--      Its EXECUTE is revoked from public, anon and authenticated and granted to
--      service_role only, so no caller today can steer name resolution. The pin is worth
--      the line because it is a payment function: the argument for pinning is strongest
--      on the function everyone assumes is safe because only one role can call it.
--   2. ENABLE ROW LEVEL SECURITY on the three tables that never had it:
--      canonical_dedupe_hash_backfill_progress, internal_ingestion,
--      repair_645_backfill_progress. None carries an anon or authenticated grant today.
--      That is the argument for doing it now: the cost is a line each, and the day
--      someone adds a grant is the day it stops being free. No policies are added on
--      purpose - RLS with no policy is deny-all for everyone but the owner, which is the
--      correct state for internal bookkeeping tables.
--
-- Security: no behaviour change for the service role, which owns the writes on all four
--   objects. No anon or authenticated path reaches any of them.
--
-- SCHEMA RULE this PR exists to record (see PR body):
--   An anon-granted view bypasses RLS unless it is declared WITH (security_invoker = true),
--   because a view runs as its owner by default. public.jobs_public relies on that
--   deliberately and NULLs salary, direct_apply_url, source_url and raw_payload;
--   public.job_postings_public does the same. If you add a view and grant it to anon,
--   either set security_invoker = true or strip the sensitive columns in the view body.
--
-- PRE:    select p.proname, p.proconfig from pg_proc p
--           where p.oid = to_regprocedure('public.fulfil_payment_order(text,uuid,text)');
--         -- expect proconfig null or not containing search_path
--         select relname, relrowsecurity from pg_class
--           where oid in ('public.canonical_dedupe_hash_backfill_progress'::regclass,
--                         'public.internal_ingestion'::regclass,
--                         'public.repair_645_backfill_progress'::regclass);
--         -- expect relrowsecurity false
-- VERIFY: select p.proconfig from pg_proc p
--           where p.oid = to_regprocedure('public.fulfil_payment_order(text,uuid,text)');
--         -- expect {search_path=public}
--         select relname, relrowsecurity from pg_class
--           where oid in ('public.canonical_dedupe_hash_backfill_progress'::regclass,
--                         'public.internal_ingestion'::regclass,
--                         'public.repair_645_backfill_progress'::regclass);
--         -- expect relrowsecurity true for all three
-- ROLLBACK:
--   ALTER FUNCTION public.fulfil_payment_order(text, uuid, text) RESET search_path;
--   ALTER TABLE public.canonical_dedupe_hash_backfill_progress DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.internal_ingestion DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.repair_645_backfill_progress DISABLE ROW LEVEL SECURITY;
-- ==============================================================================

-- 1. Pin search_path on the payment fulfilment function.
DO $$
BEGIN
  IF to_regprocedure('public.fulfil_payment_order(text,uuid,text)') IS NOT NULL THEN
    ALTER FUNCTION public.fulfil_payment_order(text, uuid, text) SET search_path = public;
  END IF;
END $$;

-- 2. Enable RLS on the three internal tables that never had it. No policies on purpose.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'canonical_dedupe_hash_backfill_progress',
    'internal_ingestion',
    'repair_645_backfill_progress'
  ] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    END IF;
  END LOOP;
END $$;
