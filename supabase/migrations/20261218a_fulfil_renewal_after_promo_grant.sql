-- A paid renewal must always grant, even when the Pro it replaces came from a promo code or a hand grant.
--
-- Before this change fulfil_subscription_renewal refused any subscription row whose provider was not
-- 'razorpay' (INVALID_PROVIDER). A promo-granted Pro row carries provider 'promo', so a reader who redeemed a
-- full-grant code and then paid through Razorpay for a higher plan had the payment taken and the grant
-- refused. The order-side check is untouched: a non-Razorpay order still cannot be fulfilled here, which is
-- what keeps a promo order from becoming a paid one. Only the subscription-side check learns the exception,
-- and only when the order being fulfilled is a real Razorpay order.
--
-- Provider, plan and period are written from the paid order by the UPDATE/INSERT already in the function, so
-- the promo label is replaced by the payment rather than sitting beside it.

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

  v_expected_amount := v_plan_row.price_paise;

  -- Live cycle requirement: require p_amount_paise > 0 and equal to plan price.
  -- Zero fallback to pending order amount!
  IF p_expected_mode = 'live' THEN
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
        'error', format('Payment amount %s does not match plan price %s for plan %s', p_amount_paise, v_expected_amount, v_plan_code)
      );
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
      amount = v_expected_amount,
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
      v_expected_amount,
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
    'amount', v_updated_sub.amount
  );
END;
$function$

-- ROLLBACK
-- Restores the definition the repository carried before this migration - the fulfil_subscription_renewal body of
-- supabase/migrations/20261115a_autorenew.sql, verbatim, including its refusal of any non-Razorpay subscription.
-- "Drop the function" is not a rollback here: this is a live payment path and the previous body is the only thing that
-- keeps a renewal fulfilment working. Running it re-introduces the defect this migration fixes (a paid renewal does not
-- grant when the Pro it replaces came from a promo code or a hand grant), so it is a deliberate decision, not a tidy-up.
-- NOTE: manual restore, one autocommit block; the statements below are commented on purpose.
--
-- CREATE OR REPLACE FUNCTION public.fulfil_subscription_renewal(
--   p_razorpay_subscription_id text,
--   p_payment_id text,
--   p_expected_mode text DEFAULT 'live',
--   p_amount_paise numeric DEFAULT NULL,
--   p_event_timestamp numeric DEFAULT NULL
-- )
-- RETURNS jsonb
-- LANGUAGE plpgsql
-- SECURITY DEFINER
-- SET search_path = public
-- SET statement_timeout = '15s'
-- AS $$
-- DECLARE
--   v_order record;
--   v_sub record;
--   v_updated_sub record;
--   v_plan_row record;
--   v_user_id uuid;
--   v_plan_code text;
--   v_duration int := 30;
--   v_expected_amount int;
--   v_mode text;
--   v_base_time timestamptz;
--   v_new_end timestamptz;
--   v_period_start timestamptz;
--   v_processed_payments jsonb;
--   v_new_meta jsonb;
--   v_has_sub boolean := false;
--   v_curr_order_time timestamptz;
--   v_is_valid_pending boolean := false;
--   v_last_event_time numeric;
--   v_incoming_ms numeric;
--   v_stored_ms numeric;
--   v_is_older_payment boolean := false;
--   v_new_status text;
--   v_new_cancel boolean;
--   v_new_grace timestamptz;
-- BEGIN
--   -- 0. Validate subscription ID input
--   IF p_razorpay_subscription_id IS NULL OR trim(p_razorpay_subscription_id) = '' THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'INVALID_SUBSCRIPTION_ID',
--       'error', 'Subscription ID is required'
--     );
--   END IF;
--
--   -- 1. Validate payment ID input (reject missing payment_id for any grant)
--   IF p_payment_id IS NULL OR trim(p_payment_id) = '' THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'MISSING_PAYMENT_ID',
--       'error', 'Payment ID is required for subscription grant'
--     );
--   END IF;
--
--   p_razorpay_subscription_id := trim(p_razorpay_subscription_id);
--   p_payment_id := trim(p_payment_id);
--
--   -- 2. Validate expected mode parameter (Strict: reject NULL or unknown mode)
--   IF p_expected_mode IS NULL OR p_expected_mode NOT IN ('test', 'live') THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'INVALID_EXPECTED_MODE',
--       'error', 'Expected mode must be test or live'
--     );
--   END IF;
--
--   -- 3. Discover user and pending/existing order from payment_orders
--   SELECT * INTO v_order
--   FROM public.payment_orders
--   WHERE provider_order_id = p_razorpay_subscription_id
--   ORDER BY created_at DESC
--   LIMIT 1;
--
--   IF FOUND THEN
--     v_user_id := v_order.user_id;
--   ELSE
--     -- Fallback: check subscriptions table
--     SELECT * INTO v_sub
--     FROM public.subscriptions
--     WHERE subscription_id = p_razorpay_subscription_id
--        OR metadata->>'razorpay_subscription_id' = p_razorpay_subscription_id
--        OR metadata->>'subscription_id' = p_razorpay_subscription_id
--     LIMIT 1;
--
--     IF FOUND THEN
--       v_user_id := v_sub.user_id;
--     END IF;
--   END IF;
--
--   IF v_user_id IS NULL THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'SUBSCRIPTION_NOT_FOUND',
--       'error', format('Subscription order not found for identifier: %s', p_razorpay_subscription_id)
--     );
--   END IF;
--
--   -- 4. Advisory xact lock on user ID FIRST (deadlock prevention across all RPCs)
--   PERFORM pg_advisory_xact_lock(hashtext(v_user_id::text));
--
--   -- 5. Lock and load authoritative subscriptions row for this user SECOND
--   SELECT * INTO v_sub
--   FROM public.subscriptions
--   WHERE user_id = v_user_id
--   FOR UPDATE;
--   v_has_sub := FOUND;
--
--   -- Also lock the payment order if found
--   IF v_order.id IS NOT NULL THEN
--     SELECT * INTO v_order
--     FROM public.payment_orders
--     WHERE id = v_order.id
--     FOR UPDATE;
--   END IF;
--
--   -- 6. Provider Verification
--   IF v_order.id IS NOT NULL AND v_order.provider IS NOT NULL AND v_order.provider <> 'razorpay' THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'INVALID_PROVIDER',
--       'error', 'Only razorpay subscription orders can be fulfilled'
--     );
--   END IF;
--   IF v_has_sub AND v_sub.provider IS NOT NULL AND v_sub.provider <> 'razorpay' THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'INVALID_PROVIDER',
--       'error', 'Only razorpay subscription orders can be fulfilled'
--     );
--   END IF;
--
--   -- 7. Mode Isolation Check
--   -- Gap 2: NULL stored payment mode (order mode + subscription metadata both NULL)
--   -- must NOT grant a live entitlement when p_expected_mode = live. Fail closed!
--   v_mode := COALESCE(v_order.mode, v_sub.metadata->>'mode');
--   IF v_mode IS NULL OR trim(v_mode) = '' THEN
--     IF p_expected_mode = 'live' THEN
--       RETURN jsonb_build_object(
--         'success', false,
--         'code', 'MODE_UNKNOWN',
--         'error', 'Stored payment mode is missing or unknown; cannot grant live entitlement'
--       );
--     END IF;
--   ELSIF v_mode <> p_expected_mode THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'MODE_MISMATCH',
--       'error', format('Order mode (%s) does not match expected fulfillment mode (%s)', v_mode, p_expected_mode)
--     );
--   END IF;
--
--   -- 8. Server Ban Check (Fail-closed on blocked_users)
--   IF EXISTS (SELECT 1 FROM public.blocked_users WHERE user_id = v_user_id) THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'USER_BANNED',
--       'error', 'Account is suspended'
--     );
--   END IF;
--
--   -- 9. Test Mode Isolation: Mark order paid if needed, never grant live entitlement
--   IF p_expected_mode = 'test' OR v_mode = 'test' THEN
--     IF v_order.id IS NOT NULL AND v_order.status <> 'paid' THEN
--       UPDATE public.payment_orders
--       SET status = 'paid', paid_at = COALESCE(paid_at, now())
--       WHERE id = v_order.id;
--     END IF;
--
--     RETURN jsonb_build_object(
--       'success', true,
--       'test_mode', true,
--       'is_pro', false,
--       'already_paid', (v_order.status = 'paid'),
--       'message', 'Test subscription cycle processed; zero real entitlements granted'
--     );
--   END IF;
--
--   -- 10. Rebind Protection (Fail CLOSED):
--   -- If incoming subscription id is not the currently bound mandate, only accept if it is
--   -- a strictly newer single pending created order with verified order timestamp history.
--   IF v_has_sub AND v_sub.subscription_id IS NOT NULL AND v_sub.subscription_id <> p_razorpay_subscription_id THEN
--     v_is_valid_pending := false;
--     IF v_order.id IS NOT NULL AND v_order.status = 'created' THEN
--       SELECT created_at INTO v_curr_order_time
--       FROM public.payment_orders
--       WHERE provider_order_id = v_sub.subscription_id
--       ORDER BY created_at DESC
--       LIMIT 1;
--
--       -- Fail CLOSED: require current order timestamp to be available AND new order strictly newer
--       IF v_curr_order_time IS NOT NULL AND v_order.created_at > v_curr_order_time THEN
--         IF NOT EXISTS (
--           SELECT 1 FROM public.payment_orders
--           WHERE user_id = v_user_id
--             AND status = 'created'
--             AND id <> v_order.id
--             AND created_at > v_order.created_at
--         ) THEN
--           v_is_valid_pending := true;
--         END IF;
--       END IF;
--     END IF;
--
--     IF NOT v_is_valid_pending THEN
--       RETURN jsonb_build_object(
--         'success', true,
--         'ignored', true,
--         'code', 'OLD_MANDATE_IGNORED',
--         'reason', 'OLD_MANDATE_IGNORED',
--         'message', format('Mandate %s is not current or pending; ignored', p_razorpay_subscription_id),
--         'current_mandate', v_sub.subscription_id,
--         'attempted_mandate', p_razorpay_subscription_id
--       );
--     END IF;
--   END IF;
--
--   -- 11. Idempotency on payment_id / cycle via payment-cycle ledger
--   v_processed_payments := COALESCE(v_sub.metadata->'processed_payments', '[]'::jsonb);
--   IF (v_has_sub AND (
--         v_processed_payments ? p_payment_id OR
--         v_sub.metadata->>'initial_payment_id' = p_payment_id OR
--         v_sub.metadata->>'last_payment_id' = p_payment_id OR
--         v_sub.metadata->>'last_renewal_payment_id' = p_payment_id
--       ))
--      OR (v_order.id IS NOT NULL AND v_order.status = 'paid' AND COALESCE(v_order.metadata->>'payment_id', '') = p_payment_id)
--   THEN
--     RETURN jsonb_build_object(
--       'success', true,
--       'already_processed', true,
--       'is_pro', true,
--       'subscription_id', v_sub.id,
--       'razorpay_subscription_id', p_razorpay_subscription_id,
--       'user_id', v_user_id,
--       'plan_id', v_sub.plan_id,
--       'current_period_end', v_sub.current_period_end,
--       'payment_id', p_payment_id,
--       'amount', v_sub.amount,
--       'message', 'Payment ID already processed for this cycle; zero duplicate extension'
--     );
--   END IF;
--
--   -- 12. Monotonic watermark resolution (normalized to ms)
--   -- A captured payment with an UNSEEN payment id that arrives older than the watermark
--   -- must NOT be discarded. We credit it via the payment-cycle ledger while keeping
--   -- the watermark monotonic with greatest().
--   v_last_event_time := NULL;
--   v_stored_ms := NULL;
--   IF v_has_sub AND v_sub.metadata ? 'last_event_time' AND (v_sub.metadata->>'last_event_time') ~ '^[0-9]+(\.[0-9]+)?$' THEN
--     v_last_event_time := (v_sub.metadata->>'last_event_time')::numeric;
--     v_stored_ms := CASE WHEN v_last_event_time >= 1e11 THEN round(v_last_event_time) ELSE round(v_last_event_time * 1000) END;
--   END IF;
--
--   v_incoming_ms := NULL;
--   IF p_event_timestamp IS NOT NULL AND p_event_timestamp > 0 THEN
--     v_incoming_ms := CASE WHEN p_event_timestamp >= 1e11 THEN round(p_event_timestamp) ELSE round(p_event_timestamp * 1000) END;
--   END IF;
--
--   -- Older or untimestamped payments credit time via ledger, but must NOT reset newer lifecycle state!
--   v_is_older_payment := false;
--   IF v_has_sub THEN
--     IF v_incoming_ms IS NULL THEN
--       v_is_older_payment := true;
--     ELSIF v_stored_ms IS NOT NULL AND v_incoming_ms < v_stored_ms THEN
--       v_is_older_payment := true;
--     END IF;
--   END IF;
--
--   -- 13. Validate plan id and amount against configured plans
--   v_plan_code := COALESCE(v_order.plan_code, v_sub.plan_id);
--   IF v_plan_code IS NULL OR trim(v_plan_code) = '' THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'MISSING_PLAN_CODE',
--       'error', 'Subscription has no associated plan code'
--     );
--   END IF;
--
--   SELECT * INTO v_plan_row
--   FROM public.plans
--   WHERE code = v_plan_code AND is_active = true;
--
--   IF NOT FOUND THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'INVALID_PLAN_CODE',
--       'error', format('Plan code %s is not a valid active plan in catalog', v_plan_code)
--     );
--   END IF;
--
--   v_expected_amount := v_plan_row.price_paise;
--
--   -- Live cycle requirement: require p_amount_paise > 0 and equal to plan price.
--   -- Zero fallback to pending order amount!
--   IF p_expected_mode = 'live' THEN
--     IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
--       RETURN jsonb_build_object(
--         'success', false,
--         'code', 'INVALID_PAYMENT_AMOUNT',
--         'error', 'Payment amount in paise must be positive for live cycle'
--       );
--     END IF;
--
--     IF p_amount_paise <> v_expected_amount THEN
--       RETURN jsonb_build_object(
--         'success', false,
--         'code', 'PLAN_AMOUNT_MISMATCH',
--         'error', format('Payment amount %s does not match plan price %s for plan %s', p_amount_paise, v_expected_amount, v_plan_code)
--       );
--     END IF;
--   END IF;
--
--   -- Exact duration from configured plans table (7, 30, or 90 days)
--   v_duration := v_plan_row.duration_days;
--   IF v_duration NOT IN (7, 30, 90) THEN
--     IF v_plan_code = 'weekly' THEN v_duration := 7;
--     ELSIF v_plan_code = 'quarterly' THEN v_duration := 90;
--     ELSE v_duration := 30;
--     END IF;
--   END IF;
--
--   -- 14. Compute Period Extension from max(current_period_end, now())
--   -- Preserve owed prepaid time across active, in_grace_period, past_due, trialing, etc.
--   -- Active entitlement with 20 days left + subscription.pending + 7d renewal must yield 27 days, never 7!
--   IF v_has_sub AND v_sub.current_period_end IS NOT NULL THEN
--     v_base_time := greatest(v_sub.current_period_end, now());
--   ELSE
--     v_base_time := now();
--   END IF;
--
--   v_new_end := v_base_time + (v_duration * interval '1 day');
--   -- Non-shortening guard
--   IF v_has_sub AND v_sub.current_period_end IS NOT NULL AND v_new_end < v_sub.current_period_end THEN
--     v_new_end := v_sub.current_period_end;
--   END IF;
--
--   v_period_start := COALESCE(v_sub.current_period_start, now());
--
--   -- 15. Build updated metadata including monotonic last_event_time (normalized to ms)
--   v_new_meta := COALESCE(v_sub.metadata, '{}'::jsonb);
--   v_new_meta := jsonb_set(
--     v_new_meta,
--     '{processed_payments}',
--     v_processed_payments || jsonb_build_array(p_payment_id),
--     true
--   );
--   v_new_meta := jsonb_set(v_new_meta, '{last_payment_id}', to_jsonb(p_payment_id), true);
--   v_new_meta := jsonb_set(v_new_meta, '{last_renewal_payment_id}', to_jsonb(p_payment_id), true);
--   v_new_meta := jsonb_set(v_new_meta, '{last_paid_at}', to_jsonb(now()), true);
--   v_new_meta := jsonb_set(v_new_meta, '{razorpay_subscription_id}', to_jsonb(p_razorpay_subscription_id), true);
--   IF NOT (v_new_meta ? 'initial_payment_id') THEN
--     v_new_meta := jsonb_set(v_new_meta, '{initial_payment_id}', to_jsonb(p_payment_id), true);
--   END IF;
--
--   -- Monotonic watermark: normalize to milliseconds before greatest() storage
--   IF v_stored_ms IS NOT NULL THEN
--     IF v_incoming_ms IS NOT NULL THEN
--       v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(greatest(v_stored_ms, v_incoming_ms)), true);
--     ELSE
--       v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(v_stored_ms), true);
--     END IF;
--   ELSIF v_incoming_ms IS NOT NULL THEN
--     v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(v_incoming_ms), true);
--   END IF;
--
--   -- 16. Upsert/Update subscriptions row (Store exact paise amount integer: 69200, 149900, 399900)
--   -- Older unseen payments credit time but do NOT reset newer lifecycle state
--   -- (cancel_at_period_end, status, grace_period_end are preserved)
--   IF v_is_older_payment THEN
--     v_new_status := COALESCE(v_sub.status, 'active');
--     v_new_cancel := COALESCE(v_sub.cancel_at_period_end, false);
--     v_new_grace := v_sub.grace_period_end;
--   ELSE
--     v_new_status := 'active';
--     v_new_cancel := false;
--     v_new_grace := NULL;
--   END IF;
--
--   IF v_has_sub THEN
--     UPDATE public.subscriptions
--     SET
--       subscription_id = p_razorpay_subscription_id,
--       plan_id = v_plan_code,
--       provider = 'razorpay',
--       status = v_new_status,
--       current_period_start = v_period_start,
--       current_period_end = v_new_end,
--       cancel_at_period_end = v_new_cancel,
--       grace_period_end = v_new_grace,
--       metadata = v_new_meta,
--       currency = 'INR',
--       amount = v_expected_amount,
--       updated_at = now()
--     WHERE user_id = v_user_id
--     RETURNING * INTO v_updated_sub;
--   ELSE
--     INSERT INTO public.subscriptions (
--       user_id,
--       subscription_id,
--       plan_id,
--       provider,
--       status,
--       current_period_start,
--       current_period_end,
--       cancel_at_period_end,
--       metadata,
--       currency,
--       amount,
--       updated_at
--     ) VALUES (
--       v_user_id,
--       p_razorpay_subscription_id,
--       v_plan_code,
--       'razorpay',
--       'active',
--       v_period_start,
--       v_new_end,
--       false,
--       v_new_meta,
--       'INR',
--       v_expected_amount,
--       now()
--     )
--     RETURNING * INTO v_updated_sub;
--   END IF;
--
--   -- 17. Mark payment_orders row as paid
--   IF v_order.id IS NOT NULL THEN
--     UPDATE public.payment_orders
--     SET
--       status = 'paid',
--       paid_at = COALESCE(paid_at, now()),
--       metadata = jsonb_set(COALESCE(payment_orders.metadata, '{}'::jsonb), '{payment_id}', to_jsonb(p_payment_id), true)
--     WHERE id = v_order.id;
--   END IF;
--
--   -- 18. Extend active unexpired add-on credits to match newly extended subscription period
--   UPDATE public.user_addon_credits
--   SET expires_at = v_new_end
--   WHERE user_id = v_user_id
--     AND expires_at >= now()
--     AND sets_remaining > 0;
--
--   -- 19. Return success payload
--   RETURN jsonb_build_object(
--     'success', true,
--     'already_processed', false,
--     'is_pro', true,
--     'subscription_id', v_updated_sub.id,
--     'razorpay_subscription_id', p_razorpay_subscription_id,
--     'user_id', v_user_id,
--     'plan_id', v_plan_code,
--     'duration_days', v_duration,
--     'current_period_end', v_updated_sub.current_period_end,
--     'payment_id', p_payment_id,
--     'amount', v_updated_sub.amount
--   );
-- END;
-- $$;

