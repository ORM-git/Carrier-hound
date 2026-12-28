-- ============================================================================
-- Migration: 20261224g_subscription_gateway_period.sql
-- Status:    APPLIED 2026-12-27 - no sha256 recorded for this row, and that is the fact
--            rather than a gap to fill: the row predates checksum capture, and the
--            migration was found already applied in production rather than run from
--            here, so there was never a file hash to store. public.schema_migrations
--            reads applied_at 2026-12-27 06:32:22Z with checksum NULL.
--            The proof for this one is the body, not a hash: the deployed function and
--            the committed file were compared character for character and matched
--            (2,448 each). The earlier revision said NOT APPLIED and was true when it
--            was written; the only thing wrong here was the header.
-- idempotent: one new function, no table, column, constraint or data change.
--
-- Why: Razorpay bills monthly and 3-calendar-month subscriptions on calendar
-- dates, while plans.duration_days is a fixed 7/30/90. A 31-day month therefore
-- expired access one day before the next charge, and a 28-day February left
-- access running a day past the paid period. The fulfilment RPC keeps its
-- entitlement rule (the plan's day count, plus any owed prepaid time); this
-- function records the period the gateway itself says was paid for, and can only
-- ever move current_period_end forward.
--
-- Called by the webhook after a successful fulfil_subscription_renewal /
-- subscription.activated. Missing function is tolerated by the app (access keeps
-- the day count), so shipping the code before this migration is safe.
--
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261224g_subscription_gateway_period.sql
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.extend_subscription_to_gateway_period(
  p_razorpay_subscription_id text,
  p_period_start timestamptz,
  p_period_end timestamptz,
  p_expected_mode text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub public.subscriptions%ROWTYPE;
  v_previous_end timestamptz;
  v_new_end timestamptz;
  v_new_start timestamptz;
  v_stored_mode text;
BEGIN
  IF p_razorpay_subscription_id IS NULL OR length(btrim(p_razorpay_subscription_id)) = 0 THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_SUBSCRIPTION_ID');
  END IF;

  IF p_period_end IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'MISSING_PERIOD_END');
  END IF;

  SELECT * INTO v_sub
  FROM public.subscriptions
  WHERE subscription_id = btrim(p_razorpay_subscription_id)
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    -- Not our mandate: nothing to extend. The caller already decided what to do with the payment.
    RETURN jsonb_build_object('success', false, 'code', 'SUBSCRIPTION_NOT_FOUND');
  END IF;

  -- Mode isolation: never let a test-mode payload touch a live row, or the reverse.
  v_stored_mode := v_sub.metadata->>'mode';
  IF p_expected_mode IS NOT NULL AND v_stored_mode IS NOT NULL AND v_stored_mode <> p_expected_mode THEN
    RETURN jsonb_build_object('success', false, 'code', 'MODE_MISMATCH');
  END IF;

  -- Only a live entitlement may be extended; a cancelled or expired row must not be resurrected by an old event.
  IF v_sub.status IS NOT NULL AND v_sub.status NOT IN ('active', 'trialing', 'in_grace_period', 'past_due') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'NOT_ACTIVE',
      'status', v_sub.status
    );
  END IF;

  v_previous_end := v_sub.current_period_end;
  v_new_end := greatest(COALESCE(v_sub.current_period_end, p_period_end), p_period_end);

  -- Keep the earliest paid start, so the billing view never shows a period that begins after it was paid for.
  v_new_start := CASE
    WHEN p_period_start IS NULL THEN v_sub.current_period_start
    WHEN v_sub.current_period_start IS NULL THEN p_period_start
    ELSE least(v_sub.current_period_start, p_period_start)
  END;

  IF v_new_end = v_previous_end AND v_new_start IS NOT DISTINCT FROM v_sub.current_period_start THEN
    RETURN jsonb_build_object(
      'success', true,
      'changed', false,
      'current_period_end', v_new_end
    );
  END IF;

  UPDATE public.subscriptions
  SET
    current_period_start = v_new_start,
    current_period_end = v_new_end,
    metadata = jsonb_set(
      COALESCE(metadata, '{}'::jsonb),
      '{gateway_period_end}',
      to_jsonb(v_new_end),
      true
    ),
    updated_at = now()
  WHERE id = v_sub.id;

  RETURN jsonb_build_object(
    'success', true,
    'changed', true,
    'previous_period_end', v_previous_end,
    'current_period_end', v_new_end
  );
END;
$$;

REVOKE ALL ON FUNCTION public.extend_subscription_to_gateway_period(text, timestamptz, timestamptz, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.extend_subscription_to_gateway_period(text, timestamptz, timestamptz, text) FROM anon, authenticated;

COMMENT ON FUNCTION public.extend_subscription_to_gateway_period(text, timestamptz, timestamptz, text) IS
  'Stores the paid period Razorpay reports for a subscription cycle. Monotonic: only lengthens current_period_end. Called by the Razorpay webhook after a successful grant.';

COMMIT;

-- ============================================================================
-- ROLLBACK (run manually as its own statement, after the COMMIT above):
--   DROP FUNCTION IF EXISTS public.extend_subscription_to_gateway_period(text, timestamptz, timestamptz, text);
-- Dropping it changes no row: the function writes current_period_end only when it is called, and every period it has
-- already written stays written. What it costs: the webhook's call becomes a no-op it tolerates (a missing function is
-- tolerated by the app by design), so access falls back to plans.duration_days - the 7/30/90 day count that expired a
-- 31-day month one day early and left a 28-day February running a day long. Nothing else reads it.
-- ============================================================================
