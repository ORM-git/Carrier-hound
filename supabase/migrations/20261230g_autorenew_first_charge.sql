-- ============================================================================
-- Migration: 20261230g_autorenew_first_charge.sql
-- Status: NOT APPLIED - staged for the keeper; additive, function-only, no table change.
-- Record after applying: node scripts/record-migration.cjs 20261230g_autorenew_first_charge.sql
--
-- Why: 20261229d keyed a renewal to the amount the customer agreed to, read from payment_orders.amount_paise.
-- Under a discounted first month the create route records the FIRST charge there (47900 for monthly), so the
-- agreed amount becomes 47900 and the second cycle, charged the recurring 79900, is refused
-- PLAN_AMOUNT_MISMATCH on every retry, forever, with the buyer's access stopping a month after they paid.
-- One charge at a discount is not a different price; it is one payment at a lower amount.
--
-- What changes: when the subscription row carries metadata.first_charge_paise, the first cycle on that
-- mandate accepts that amount once, and every cycle after it accepts only the recurring amount
-- (metadata.recurring_paise, else plans.price_paise, pinned onto the row by this grant so a later catalogue
-- change cannot break a renewal that is already running). The row's amount and agreed_amount_paise record the
-- recurring amount, never the one-off first charge.
--
-- Charged the full price on the first cycle: access is granted anyway - the buyer paid more than the offer,
-- not less - and the difference is recorded as first_charge_refund_due_paise on the subscription metadata and
-- returned as refund_due_paise. Nothing issues a refund automatically; the record is what makes one possible.
--
-- No first_charge_paise stored: nothing below runs, and the function behaves exactly as 20261229d, including
-- AGREED_AMOUNT_UNKNOWN when no amount was ever recorded. This migration is inert until the create route
-- stores the two amounts, so it ships alone, ahead of any visible change.
--
-- Per plan: the amounts are read per subscription, never from a table of plan prices, so weekly, monthly and
-- quarterly all get the same rule with their own numbers. Nothing here names a plan.
--
-- Base: the live definition from 20261229d_autorenew_agreed_amount.sql. Everything outside the four changed
-- hunks below is byte-identical to it, including the promo-provider exception carried from 20261218a.
--
-- Rollback: re-apply the 20261229d definition (same signature, CREATE OR REPLACE, no data change to undo). Do
-- not drop the function: this is a live payment path and the previous body is the only thing that keeps
-- fulfilment working. Rows granted under this definition keep their metadata; 20261229d reads
-- agreed_amount_paise, which this definition writes as the recurring amount.
--
-- Safety: single atomic transaction; CREATE OR REPLACE of one function with its existing signature; no table,
-- column, index or grant change.
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.fulfil_subscription_renewal(p_razorpay_subscription_id text, p_payment_id text, p_expected_mode text DEFAULT 'live'::text, p_amount_paise numeric DEFAULT NULL::numeric, p_event_timestamp numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '15s'
AS $function$
DECLARE
  v_order record;
  v_sub record;
  v_updated_sub record;
  v_plan_row record;
  v_user_id uuid;
  v_plan_code text;
  v_duration int := 30;
  v_expected_amount int;
  v_agreed_amount int;
  v_agreed_source text;
  v_first_charge int;
  v_recurring_amount int;
  v_first_charge_pending boolean := false;
  v_refund_due int;
  v_mode text;
  v_base_time timestamptz;
  v_new_end timestamptz;
  v_period_start timestamptz;
  v_processed_payments jsonb;
  v_new_meta jsonb;
  v_has_sub boolean := false;
  v_curr_order_time timestamptz;
  v_is_valid_pending boolean := false;
  v_last_event_time numeric;
  v_incoming_ms numeric;
  v_stored_ms numeric;
  v_is_older_payment boolean := false;
  v_new_status text;
  v_new_cancel boolean;
  v_new_grace timestamptz;
BEGIN
  -- 0. Validate subscription ID input
  IF p_razorpay_subscription_id IS NULL OR trim(p_razorpay_subscription_id) = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_SUBSCRIPTION_ID',
      'error', 'Subscription ID is required'
    );
  END IF;

  -- 1. Validate payment ID input (reject missing payment_id for any grant)
  IF p_payment_id IS NULL OR trim(p_payment_id) = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MISSING_PAYMENT_ID',
      'error', 'Payment ID is required for subscription grant'
    );
  END IF;

  p_razorpay_subscription_id := trim(p_razorpay_subscription_id);
  p_payment_id := trim(p_payment_id);

  -- 2. Validate expected mode parameter (Strict: reject NULL or unknown mode)
  IF p_expected_mode IS NULL OR p_expected_mode NOT IN ('test', 'live') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_EXPECTED_MODE',
      'error', 'Expected mode must be test or live'
    );
  END IF;

  -- 3. Discover user and pending/existing order from payment_orders
  SELECT * INTO v_order
  FROM public.payment_orders
  WHERE provider_order_id = p_razorpay_subscription_id
  ORDER BY created_at DESC
  LIMIT 1;

  IF FOUND THEN
    v_user_id := v_order.user_id;
  ELSE
    -- Fallback: check subscriptions table
    SELECT * INTO v_sub
    FROM public.subscriptions
    WHERE subscription_id = p_razorpay_subscription_id
       OR metadata->>'razorpay_subscription_id' = p_razorpay_subscription_id
       OR metadata->>'subscription_id' = p_razorpay_subscription_id
    LIMIT 1;

    IF FOUND THEN
      v_user_id := v_sub.user_id;
    END IF;
  END IF;

  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'SUBSCRIPTION_NOT_FOUND',
      'error', format('Subscription order not found for identifier: %s', p_razorpay_subscription_id)
    );
  END IF;

  -- 4. Advisory xact lock on user ID FIRST (deadlock prevention across all RPCs)
  PERFORM pg_advisory_xact_lock(hashtext(v_user_id::text));

  -- 5. Lock and load authoritative subscriptions row for this user SECOND
  SELECT * INTO v_sub
  FROM public.subscriptions
  WHERE user_id = v_user_id
  FOR UPDATE;
  v_has_sub := FOUND;

  -- Also lock the payment order if found
  IF v_order.id IS NOT NULL THEN
    SELECT * INTO v_order
    FROM public.payment_orders
    WHERE id = v_order.id
    FOR UPDATE;
  END IF;

  -- 6. Provider Verification
  IF v_order.id IS NOT NULL AND v_order.provider IS NOT NULL AND v_order.provider <> 'razorpay' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PROVIDER',
      'error', 'Only razorpay subscription orders can be fulfilled'
    );
  END IF;
  -- A subscription whose provider is not Razorpay is one that was granted without a mandate: a promo
  -- redemption (owner, 18 Dec) or a hand grant. A reader who later pays through Razorpay must get the grant
  -- they paid for, so the order being fulfilled decides: when it is a real Razorpay order the existing
  -- non-Razorpay subscription is replaced by this payment (the UPDATE below writes provider 'razorpay'), and
  -- when it is not, the refusal below still stands. The order-side check above is unchanged and still refuses
  -- a non-Razorpay order outright, so this cannot become a second way to fulfil a promo order.
  IF v_has_sub AND v_sub.provider IS NOT NULL AND v_sub.provider <> 'razorpay'
     AND NOT (v_order.id IS NOT NULL AND v_order.provider = 'razorpay') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PROVIDER',
      'error', 'Only razorpay subscription orders can be fulfilled'
    );
  END IF;

  -- 7. Mode Isolation Check
  -- Gap 2: NULL stored payment mode (order mode + subscription metadata both NULL)
  -- must NOT grant a live entitlement when p_expected_mode = live. Fail closed!
  v_mode := COALESCE(v_order.mode, v_sub.metadata->>'mode');
  IF v_mode IS NULL OR trim(v_mode) = '' THEN
    IF p_expected_mode = 'live' THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'MODE_UNKNOWN',
        'error', 'Stored payment mode is missing or unknown; cannot grant live entitlement'
      );
    END IF;
  ELSIF v_mode <> p_expected_mode THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MODE_MISMATCH',
      'error', format('Order mode (%s) does not match expected fulfillment mode (%s)', v_mode, p_expected_mode)
    );
  END IF;

  -- 8. Server Ban Check (Fail-closed on blocked_users)
  IF EXISTS (SELECT 1 FROM public.blocked_users WHERE user_id = v_user_id) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'USER_BANNED',
      'error', 'Account is suspended'
    );
  END IF;

  -- 9. Test Mode Isolation: Mark order paid if needed, never grant live entitlement
  IF p_expected_mode = 'test' OR v_mode = 'test' THEN
    IF v_order.id IS NOT NULL AND v_order.status <> 'paid' THEN
      UPDATE public.payment_orders
      SET status = 'paid', paid_at = COALESCE(paid_at, now())
      WHERE id = v_order.id;
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'test_mode', true,
      'is_pro', false,
      'already_paid', (v_order.status = 'paid'),
      'message', 'Test subscription cycle processed; zero real entitlements granted'
    );
  END IF;

  -- 10. Rebind Protection (Fail CLOSED):
  -- If incoming subscription id is not the currently bound mandate, only accept if it is
  -- a strictly newer single pending created order with verified order timestamp history.
  IF v_has_sub AND v_sub.subscription_id IS NOT NULL AND v_sub.subscription_id <> p_razorpay_subscription_id THEN
    v_is_valid_pending := false;
    IF v_order.id IS NOT NULL AND v_order.status = 'created' THEN
      SELECT created_at INTO v_curr_order_time
      FROM public.payment_orders
      WHERE provider_order_id = v_sub.subscription_id
      ORDER BY created_at DESC
      LIMIT 1;

      -- Fail CLOSED: require current order timestamp to be available AND new order strictly newer
      IF v_curr_order_time IS NOT NULL AND v_order.created_at > v_curr_order_time THEN
        IF NOT EXISTS (
          SELECT 1 FROM public.payment_orders
          WHERE user_id = v_user_id
            AND status = 'created'
            AND id <> v_order.id
            AND created_at > v_order.created_at
        ) THEN
          v_is_valid_pending := true;
        END IF;
      END IF;
    END IF;

    IF NOT v_is_valid_pending THEN
      RETURN jsonb_build_object(
        'success', true,
        'ignored', true,
        'code', 'OLD_MANDATE_IGNORED',
        'reason', 'OLD_MANDATE_IGNORED',
        'message', format('Mandate %s is not current or pending; ignored', p_razorpay_subscription_id),
        'current_mandate', v_sub.subscription_id,
        'attempted_mandate', p_razorpay_subscription_id
      );
    END IF;
  END IF;

  -- 11. Idempotency on payment_id / cycle via payment-cycle ledger
  v_processed_payments := COALESCE(v_sub.metadata->'processed_payments', '[]'::jsonb);
  IF (v_has_sub AND (
        v_processed_payments ? p_payment_id OR
        v_sub.metadata->>'initial_payment_id' = p_payment_id OR
        v_sub.metadata->>'last_payment_id' = p_payment_id OR
        v_sub.metadata->>'last_renewal_payment_id' = p_payment_id
      ))
     OR (v_order.id IS NOT NULL AND v_order.status = 'paid' AND COALESCE(v_order.metadata->>'payment_id', '') = p_payment_id)
  THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_processed', true,
      'is_pro', true,
      'subscription_id', v_sub.id,
      'razorpay_subscription_id', p_razorpay_subscription_id,
      'user_id', v_user_id,
      'plan_id', v_sub.plan_id,
      'current_period_end', v_sub.current_period_end,
      'payment_id', p_payment_id,
      'amount', v_sub.amount,
      'message', 'Payment ID already processed for this cycle; zero duplicate extension'
    );
  END IF;

  -- 12. Monotonic watermark resolution (normalized to ms)
  -- A captured payment with an UNSEEN payment id that arrives older than the watermark
  -- must NOT be discarded. We credit it via the payment-cycle ledger while keeping
  -- the watermark monotonic with greatest().
  v_last_event_time := NULL;
  v_stored_ms := NULL;
  IF v_has_sub AND v_sub.metadata ? 'last_event_time' AND (v_sub.metadata->>'last_event_time') ~ '^[0-9]+(\.[0-9]+)?$' THEN
    v_last_event_time := (v_sub.metadata->>'last_event_time')::numeric;
    v_stored_ms := CASE WHEN v_last_event_time >= 1e11 THEN round(v_last_event_time) ELSE round(v_last_event_time * 1000) END;
  END IF;

  v_incoming_ms := NULL;
  IF p_event_timestamp IS NOT NULL AND p_event_timestamp > 0 THEN
    v_incoming_ms := CASE WHEN p_event_timestamp >= 1e11 THEN round(p_event_timestamp) ELSE round(p_event_timestamp * 1000) END;
  END IF;

  -- Older or untimestamped payments credit time via ledger, but must NOT reset newer lifecycle state!
  v_is_older_payment := false;
  IF v_has_sub THEN
    IF v_incoming_ms IS NULL THEN
      v_is_older_payment := true;
    ELSIF v_stored_ms IS NOT NULL AND v_incoming_ms < v_stored_ms THEN
      v_is_older_payment := true;
    END IF;
  END IF;

  -- 13. Validate plan id and amount against configured plans
  v_plan_code := COALESCE(v_order.plan_code, v_sub.plan_id);
  IF v_plan_code IS NULL OR trim(v_plan_code) = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MISSING_PLAN_CODE',
      'error', 'Subscription has no associated plan code'
    );
  END IF;

  SELECT * INTO v_plan_row
  FROM public.plans
  WHERE code = v_plan_code AND is_active = true;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PLAN_CODE',
      'error', format('Plan code %s is not a valid active plan in catalog', v_plan_code)
    );
  END IF;

  -- 13a. The amount the customer agreed to, NOT today's plan price.
  -- The mandate charges the amount fixed when it was created: the payment_orders row for this subscription
  -- id, whose amount_paise the create route writes after validating the Razorpay plan. plans.price_paise
  -- can change after a mandate exists; keying a renewal to it fails every retry, forever.
  v_agreed_amount := NULL;
  v_agreed_source := NULL;
  IF v_order.id IS NOT NULL AND v_order.amount_paise IS NOT NULL AND v_order.amount_paise > 0 THEN
    v_agreed_amount := v_order.amount_paise;
    v_agreed_source := 'payment_orders.amount_paise';
  ELSIF v_has_sub AND (v_sub.metadata->>'agreed_amount_paise') ~ '^[0-9]+$' THEN
    v_agreed_amount := (v_sub.metadata->>'agreed_amount_paise')::int;
    v_agreed_source := 'subscriptions.metadata.agreed_amount_paise';
  END IF;

  v_expected_amount := v_agreed_amount;

  -- 13b. The first charge, when the mandate was created with one.
  -- A discounted first month is one payment at a lower amount, not a different plan price: the first cycle is
  -- charged first_charge_paise once, and every cycle after it is charged the recurring amount. Without this the
  -- first charge recorded on the order becomes the agreed amount, and the next cycle at the recurring amount is
  -- refused PLAN_AMOUNT_MISMATCH on every retry. A mandate with no first_charge_paise never enters this block.
  v_first_charge := NULL;
  IF v_has_sub AND (v_sub.metadata->>'first_charge_paise') ~ '^[0-9]+$' THEN
    v_first_charge := (v_sub.metadata->>'first_charge_paise')::int;
    IF v_first_charge <= 0 THEN
      v_first_charge := NULL;
    END IF;
  END IF;

  IF v_first_charge IS NOT NULL THEN
    -- What every cycle after the first is charged. The create route stores it beside the first charge; when it
    -- is missing, the catalogue price is the recurring amount under this shape, and the grant below pins it onto
    -- the row so a later price change cannot break a renewal that is already running.
    IF (v_sub.metadata->>'recurring_paise') ~ '^[0-9]+$' AND (v_sub.metadata->>'recurring_paise')::int > 0 THEN
      v_recurring_amount := (v_sub.metadata->>'recurring_paise')::int;
      v_agreed_source := 'subscriptions.metadata.recurring_paise';
    ELSE
      v_recurring_amount := v_plan_row.price_paise;
      v_agreed_source := 'plans.price_paise';
    END IF;
    -- The row records what a renewal is charged, never the one-off first charge.
    v_expected_amount := v_recurring_amount;

    -- The first charge is spent once: the marker this grant writes says it was, and an existing
    -- initial_payment_id says a cycle was already granted by an earlier definition.
    v_first_charge_pending := NOT (v_sub.metadata ? 'first_charge_applied_at')
                              AND NOT (v_sub.metadata ? 'initial_payment_id');
  END IF;

  -- Live cycle requirement: require p_amount_paise > 0 and equal to the amount this cycle may be.
  -- Fail closed when no amount was ever recorded: refuse this cycle loudly instead of passing on the plan
  -- price or refusing for good with no way to see why.
  IF p_expected_mode = 'live' THEN
    IF v_first_charge IS NOT NULL THEN
      IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
        RETURN jsonb_build_object(
          'success', false,
          'code', 'INVALID_PAYMENT_AMOUNT',
          'error', 'Payment amount in paise must be positive for live cycle'
        );
      END IF;

      IF v_first_charge_pending THEN
        IF p_amount_paise = v_first_charge THEN
          -- The discounted first charge, as consented.
          NULL;
        ELSIF p_amount_paise = v_recurring_amount THEN
          -- The full price was charged instead of the offer: grant what was paid for and record the difference
          -- rather than refusing a buyer who paid more. Nothing refunds automatically; this is the record.
          v_refund_due := p_amount_paise - v_first_charge;
          RAISE WARNING 'first cycle on mandate % charged % instead of the first charge %; % paise recorded as refund due',
            p_razorpay_subscription_id, p_amount_paise, v_first_charge, v_refund_due;
        ELSE
          RETURN jsonb_build_object(
            'success', false,
            'code', 'PLAN_AMOUNT_MISMATCH',
            'error', format('Payment amount %s is neither the first charge %s nor the recurring amount %s for plan %s', p_amount_paise, v_first_charge, v_recurring_amount, v_plan_code)
          );
        END IF;
      ELSE
        -- Every cycle after the first: only the recurring amount. The first charge is spent and is never
        -- accepted a second time, whatever payment id it arrives under.
        IF p_amount_paise <> v_recurring_amount THEN
          RETURN jsonb_build_object(
            'success', false,
            'code', 'PLAN_AMOUNT_MISMATCH',
            'error', format('Payment amount %s does not match the recurring amount %s for plan %s (recurring amount from %s)', p_amount_paise, v_recurring_amount, v_plan_code, v_agreed_source)
          );
        END IF;
      END IF;
    ELSE
      IF v_agreed_amount IS NULL THEN
        RETURN jsonb_build_object(
          'success', false,
          'code', 'AGREED_AMOUNT_UNKNOWN',
          'error', format('No agreed amount recorded for mandate %s; set subscriptions.metadata.agreed_amount_paise to the amount the customer consented to and retry', p_razorpay_subscription_id)
        );
      END IF;
      IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
        RETURN jsonb_build_object(
          'success', false,
          'code', 'INVALID_PAYMENT_AMOUNT',
          'error', 'Payment amount in paise must be positive for live cycle'
        );
      END IF;

      IF p_amount_paise <> v_expected_amount THEN
        RETURN jsonb_build_object(
          'success', false,
          'code', 'PLAN_AMOUNT_MISMATCH',
          'error', format('Payment amount %s does not match agreed amount %s for plan %s (agreed amount from %s)', p_amount_paise, v_agreed_amount, v_plan_code, v_agreed_source)
        );
      END IF;
    END IF;
  END IF;

  -- Exact duration from configured plans table (7, 30, or 90 days)
  v_duration := v_plan_row.duration_days;
  IF v_duration NOT IN (7, 30, 90) THEN
    IF v_plan_code = 'weekly' THEN v_duration := 7;
    ELSIF v_plan_code = 'quarterly' THEN v_duration := 90;
    ELSE v_duration := 30;
    END IF;
  END IF;

  -- 14. Compute Period Extension from max(current_period_end, now())
  -- Preserve owed prepaid time across active, in_grace_period, past_due, trialing, etc.
  -- Active entitlement with 20 days left + subscription.pending + 7d renewal must yield 27 days, never 7!
  IF v_has_sub AND v_sub.current_period_end IS NOT NULL THEN
    v_base_time := greatest(v_sub.current_period_end, now());
  ELSE
    v_base_time := now();
  END IF;

  v_new_end := v_base_time + (v_duration * interval '1 day');
  -- Non-shortening guard
  IF v_has_sub AND v_sub.current_period_end IS NOT NULL AND v_new_end < v_sub.current_period_end THEN
    v_new_end := v_sub.current_period_end;
  END IF;

  v_period_start := COALESCE(v_sub.current_period_start, now());

  -- 15. Build updated metadata including monotonic last_event_time (normalized to ms)
  v_new_meta := COALESCE(v_sub.metadata, '{}'::jsonb);
  v_new_meta := jsonb_set(
    v_new_meta,
    '{processed_payments}',
    v_processed_payments || jsonb_build_array(p_payment_id),
    true
  );
  v_new_meta := jsonb_set(v_new_meta, '{last_payment_id}', to_jsonb(p_payment_id), true);
  v_new_meta := jsonb_set(v_new_meta, '{last_renewal_payment_id}', to_jsonb(p_payment_id), true);
  v_new_meta := jsonb_set(v_new_meta, '{last_paid_at}', to_jsonb(now()), true);
  v_new_meta := jsonb_set(v_new_meta, '{razorpay_subscription_id}', to_jsonb(p_razorpay_subscription_id), true);
  -- The row records the amount a renewal is charged: the recurring amount on a discounted mandate, which is
  -- what the next cycle is compared against. Identical to 20261229d when no first charge is stored.
  IF v_expected_amount IS NOT NULL THEN
    v_new_meta := jsonb_set(v_new_meta, '{agreed_amount_paise}', to_jsonb(v_expected_amount), true);
  END IF;
  IF v_first_charge IS NOT NULL THEN
    v_new_meta := jsonb_set(v_new_meta, '{first_charge_paise}', to_jsonb(v_first_charge), true);
    IF v_recurring_amount IS NOT NULL THEN
      v_new_meta := jsonb_set(v_new_meta, '{recurring_paise}', to_jsonb(v_recurring_amount), true);
    END IF;
    IF v_first_charge_pending THEN
      v_new_meta := jsonb_set(v_new_meta, '{first_charge_applied_at}', to_jsonb(now()), true);
      IF v_refund_due IS NOT NULL AND v_refund_due > 0 THEN
        v_new_meta := jsonb_set(v_new_meta, '{first_charge_refund_due_paise}', to_jsonb(v_refund_due), true);
      END IF;
    END IF;
  END IF;
  IF NOT (v_new_meta ? 'initial_payment_id') THEN
    v_new_meta := jsonb_set(v_new_meta, '{initial_payment_id}', to_jsonb(p_payment_id), true);
  END IF;

  -- Monotonic watermark: normalize to milliseconds before greatest() storage
  IF v_stored_ms IS NOT NULL THEN
    IF v_incoming_ms IS NOT NULL THEN
      v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(greatest(v_stored_ms, v_incoming_ms)), true);
    ELSE
      v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(v_stored_ms), true);
    END IF;
  ELSIF v_incoming_ms IS NOT NULL THEN
    v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(v_incoming_ms), true);
  END IF;

  -- 16. Upsert/Update subscriptions row (Store exact paise amount integer: 69200, 149900, 399900)
  -- Older unseen payments credit time but do NOT reset newer lifecycle state
  -- (cancel_at_period_end, status, grace_period_end are preserved)
  IF v_is_older_payment THEN
    v_new_status := COALESCE(v_sub.status, 'active');
    v_new_cancel := COALESCE(v_sub.cancel_at_period_end, false);
    v_new_grace := v_sub.grace_period_end;
  ELSE
    v_new_status := 'active';
    v_new_cancel := false;
    v_new_grace := NULL;
  END IF;

  IF v_has_sub THEN
    UPDATE public.subscriptions
    SET
      subscription_id = p_razorpay_subscription_id,
      plan_id = v_plan_code,
      provider = 'razorpay',
      status = v_new_status,
      current_period_start = v_period_start,
      current_period_end = v_new_end,
      cancel_at_period_end = v_new_cancel,
      grace_period_end = v_new_grace,
      metadata = v_new_meta,
      currency = 'INR',
      -- Live mode has already refused a cycle with no agreed amount, so this is never NULL here. Keep the
      -- COALESCE anyway: a known amount must never be overwritten with NULL, whatever mode reached this line.
      amount = COALESCE(v_expected_amount, v_sub.amount),
      updated_at = now()
    WHERE user_id = v_user_id
    RETURNING * INTO v_updated_sub;
  ELSE
    INSERT INTO public.subscriptions (
      user_id,
      subscription_id,
      plan_id,
      provider,
      status,
      current_period_start,
      current_period_end,
      cancel_at_period_end,
      metadata,
      currency,
      amount,
      updated_at
    ) VALUES (
      v_user_id,
      p_razorpay_subscription_id,
      v_plan_code,
      'razorpay',
      'active',
      v_period_start,
      v_new_end,
      false,
      v_new_meta,
      'INR',
      -- Same value the previous definition wrote when nothing better was known.
      COALESCE(v_expected_amount, v_plan_row.price_paise),
      now()
    )
    RETURNING * INTO v_updated_sub;
  END IF;

  -- 17. Mark payment_orders row as paid
  IF v_order.id IS NOT NULL THEN
    UPDATE public.payment_orders
    SET
      status = 'paid',
      paid_at = COALESCE(paid_at, now()),
      metadata = jsonb_set(COALESCE(payment_orders.metadata, '{}'::jsonb), '{payment_id}', to_jsonb(p_payment_id), true)
    WHERE id = v_order.id;
  END IF;

  -- 18. Extend active unexpired add-on credits to match newly extended subscription period
  UPDATE public.user_addon_credits
  SET expires_at = v_new_end
  WHERE user_id = v_user_id
    AND expires_at >= now()
    AND sets_remaining > 0;

  -- 19. Return success payload
  RETURN jsonb_build_object(
    'success', true,
    'already_processed', false,
    'is_pro', true,
    'subscription_id', v_updated_sub.id,
    'razorpay_subscription_id', p_razorpay_subscription_id,
    'user_id', v_user_id,
    'plan_id', v_plan_code,
    'duration_days', v_duration,
    'current_period_end', v_updated_sub.current_period_end,
    'payment_id', p_payment_id,
    'amount', v_updated_sub.amount,
    'agreed_amount_paise', v_expected_amount,
    'agreed_amount_source', v_agreed_source,
    'first_charge_paise', v_first_charge,
    'recurring_paise', v_recurring_amount,
    'first_charge_applied', v_first_charge_pending,
    'refund_due_paise', v_refund_due
  );
END;
$function$;

COMMIT;
