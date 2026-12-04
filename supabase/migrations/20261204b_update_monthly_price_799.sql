-- Migration: 20261204b_update_monthly_price_799.sql
-- Description: Monthly plan regular price becomes Rs 799 (79900 paise), owner decision 4 Dec 2026.
--   weekly (399) and quarterly (2,199) are unchanged.
-- Status:      NOT APPLIED - owner applies in the Supabase SQL editor, together with the code release and the
--              Razorpay dashboard steps listed in the PR (new Rs 799 monthly Plan, env var switch), then records
--              with  node scripts/record-migration.cjs 20261204b_update_monthly_price_799
-- Effect:      New orders and renewals priced from public.plans use 79900. Existing paid orders keep their
--              recorded amount_paise; existing auto-renew mandates stay on their own Razorpay plan amount.

BEGIN;

SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_count integer;
BEGIN
  SELECT count(*) INTO v_count FROM public.plans WHERE code = 'monthly';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Preflight failed: public.plans must contain exactly one monthly row (found %)', v_count;
  END IF;
END $$;

UPDATE public.plans SET price_paise = 79900 WHERE code = 'monthly';

COMMIT;

-- Post-apply verification query:
-- SELECT code, price_paise, duration_days FROM public.plans WHERE code IN ('weekly', 'monthly', 'quarterly') ORDER BY duration_days;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
-- NOTE: rollback restores 49900
--   BEGIN;
--   SET LOCAL statement_timeout = '10s';
--   SET LOCAL lock_timeout = '5s';
--   UPDATE public.plans SET price_paise = 49900 WHERE code = 'monthly';
--   COMMIT;
-- ============================================================================
