-- Migration: 20261204b_update_monthly_price_799.sql
-- Description: Monthly plan regular price is Rs 499 (49900 paise), the price the app charges.
--   This file was written to raise monthly to Rs 799. Production never took that price: the approved price list in
--   src/config/plans.ts (PLAN_PRICING) charges Rs 499, so a database built from the repo has to charge Rs 499 too.
--   The statement below therefore records the price the app sells, not the one the filename was written for.
--   weekly and quarterly are not touched by this file.
-- Status:      NOT APPLIED - owner applies in the Supabase SQL editor, together with the code release and the
--              Razorpay dashboard steps listed in the PR, then records
--              with  node scripts/record-migration.cjs 20261204b_update_monthly_price_799
-- Effect:      New orders and renewals priced from public.plans use 49900. Existing paid orders keep their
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

UPDATE public.plans SET price_paise = 49900 WHERE code = 'monthly';

COMMIT;

-- Post-apply verification query:
-- SELECT code, price_paise, duration_days FROM public.plans WHERE code IN ('weekly', 'monthly', 'quarterly') ORDER BY duration_days;

-- ============================================================================
-- ROLLBACK: nothing to undo. The statement above leaves monthly at 49900, the price 20261117a_update_plan_prices_399_499_2199
-- set for it, so a database built from the repo and one rolled back to before this file hold the same monthly price.
-- ============================================================================
