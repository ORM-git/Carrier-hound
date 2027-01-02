-- 20270102f_promo_grant_as_live.sql
-- Status: RUNNING IN PRODUCTION ALREADY - this file records it. Applying it there changes nothing: the function is the one
-- that runs, and each check is rewritten only where it still lacks the value.
-- Record: node scripts/record-migration.cjs 20270102f_promo_grant_as_live.sql
--
-- Why (row 282): a 100% promo code gives Pro in production, and no database built from this repo could do it. Three things
-- were changed in production and never written down: promo_codes accepts 100 percent, subscriptions accepts the provider
-- 'promo', and fulfil_payment_order fulfils a promo order of zero. Until now a CREATE OR REPLACE written from the repo
-- would have removed the last one.
--
-- The function body is production's, byte for byte, as read on 2 Jan 2027: md5(prosrc) =
-- d65f3393fd7a4c36b0f42c447bd3eba5. It is not edited here, and src/app/api/billing/promo/redeem/__tests__/
-- redeemRealSql.test.ts holds that md5. It carries a second change of production's with it, because the two can't be told
-- apart in one function: a capture that arrives on an 'expired' or 'failed' order is fulfilled like a 'created' one.

BEGIN;

DO $$
BEGIN
  IF (SELECT pg_get_constraintdef(oid) FROM pg_constraint
       WHERE conrelid = 'public.promo_codes'::regclass AND conname = 'promo_codes_percent_check') NOT LIKE '%100%' THEN
    ALTER TABLE public.promo_codes
      DROP CONSTRAINT promo_codes_percent_check,
      ADD CONSTRAINT promo_codes_percent_check CHECK (percent IN (10, 15, 20, 30, 40, 50, 100));
  END IF;
  IF (SELECT pg_get_constraintdef(oid) FROM pg_constraint
       WHERE conrelid = 'public.subscriptions'::regclass AND conname = 'subscriptions_provider_check') NOT LIKE '%promo%' THEN
    ALTER TABLE public.subscriptions
      DROP CONSTRAINT subscriptions_provider_check,
      ADD CONSTRAINT subscriptions_provider_check CHECK (provider IN ('razorpay', 'stripe', 'manual', 'promo'));
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.fulfil_payment_order(
  p_provider_order_id text,
  p_user_id uuid,
  p_expected_mode text DEFAULT 'live'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '15s'
AS $function$
DECLARE
  v_order record;
  v_existing_sub record;
  v_sub record;
  v_existing_credit record;
  v_credit record;
  v_duration int;
  v_sets int;
  v_validity int;
  v_new_end timestamptz;
  v_period_start timestamptz;
  v_base_time timestamptz;
  v_prev_order_id uuid;
  v_prev_order_created timestamptz;
  v_label_plan text;
  v_label_currency text;
  v_label_amount numeric;
  v_label_meta jsonb;
  v_has_sub boolean;
  v_prior_status text;
BEGIN
  -- Validate expected mode parameter
  IF p_expected_mode NOT IN ('test', 'live') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_EXPECTED_MODE',
      'error', 'Expected mode must be either test or live'
    );
  END IF;

  -- 1. Advisory xact lock on user ID FIRST (deadlock prevention across all RPCs)
  PERFORM pg_advisory_xact_lock(hashtext(p_user_id::text));

  -- 2. Lock authoritative subscriptions row for this user SECOND
  SELECT * INTO v_existing_sub
  FROM public.subscriptions
  WHERE user_id = p_user_id
  FOR UPDATE;
  v_has_sub := FOUND;

  -- 3. Lock the order row for update THIRD
  SELECT * INTO v_order
  FROM public.payment_orders
  WHERE provider_order_id = p_provider_order_id
    AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'ORDER_NOT_FOUND',
      'error', 'Payment order not found for user'
    );
  END IF;

  -- 4. Provider verification
  IF NOT (
       v_order.provider = 'razorpay'
       OR (v_order.provider = 'promo'
           AND v_order.amount_paise = 0
           AND v_order.promo_code_id IS NOT NULL)
     ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PROVIDER',
      'error', 'Only razorpay orders, or promo orders at zero amount carrying a promo code, can be fulfilled via this function'
    );
  END IF;

  -- 5. Fail-closed Mode Check: Order mode must match expected fulfillment mode
  IF v_order.mode <> p_expected_mode THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MODE_MISMATCH',
      'error', format('Order mode (%s) does not match fulfillment mode (%s)', v_order.mode, p_expected_mode)
    );
  END IF;

  -- 6. Late-capture acceptance. By the time this runs the provider has already taken the money, so no
  --    status this table allows may refuse fulfilment: refusing here charges the reader and grants
  --    nothing, and it also blocks recordProviderPayment from recording the payment id, because that
  --    write only lands on a row that is already paid. `expired` (the reader cancelled, or an abandoned
  --    order was swept) and `failed` (an earlier attempt failed and a later one captured) are therefore
  --    fulfilled exactly like `created`. `paid` is not refused either; it takes the idempotency branch
  --    below, which grants nothing twice. A status outside the column's check constraint cannot come
  --    from a real capture, and is still refused.
  v_prior_status := v_order.status;

  IF v_order.status NOT IN ('created', 'paid', 'expired', 'failed') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'ORDER_INVALID_STATE',
      'error', format('Payment order is in an unrecognised state (%s)', v_order.status)
    );
  END IF;

  -- 7. TEST MODE ISOLATION: Zero real entitlements granted
  IF v_order.mode = 'test' THEN
    IF v_order.status = 'paid' THEN
      RETURN jsonb_build_object(
        'success', true,
        'test_mode', true,
        'is_pro', false,
        'already_paid', true,
        'order_id', v_order.id,
        'message', 'Test order already verified and marked as paid'
      );
    END IF;

    -- Mark test order paid, NEVER touch subscriptions or user_addon_credits
    UPDATE public.payment_orders
    SET status = 'paid',
        paid_at = coalesce(paid_at, now())
    WHERE id = v_order.id
    RETURNING * INTO v_order;

    RETURN jsonb_build_object(
      'success', true,
      'test_mode', true,
      'is_pro', false,
      'fulfilled_from_status', v_prior_status,
      'order_id', v_order.id,
      'already_paid', false,
      'message', 'Test payment verified; zero real entitlements granted'
    );
  END IF;

  -- 8. LIVE MODE: Idempotency check for already fulfilled live orders
  IF v_order.status = 'paid' THEN
    IF v_order.plan_code IS NOT NULL THEN
      RETURN jsonb_build_object(
        'success', true,
        'already_paid', true,
        'is_pro', true,
        'type', 'plan',
        'plan_code', v_order.plan_code,
        'order_id', v_order.id,
        'period_end', v_existing_sub.current_period_end,
        'message', 'Order already fulfilled and marked as paid'
      );
    ELSIF v_order.addon_code IS NOT NULL THEN
      SELECT * INTO v_existing_credit
      FROM public.user_addon_credits
      WHERE order_id = v_order.id;

      RETURN jsonb_build_object(
        'success', true,
        'already_paid', true,
        'is_pro', false,
        'type', 'addon',
        'addon_code', v_order.addon_code,
        'order_id', v_order.id,
        'credit_id', v_existing_credit.id,
        'expires_at', v_existing_credit.expires_at,
        'message', 'Order already fulfilled and marked as paid'
      );
    END IF;
  END IF;

  -- 9. Live Fulfillment Path A: Subscription Plan purchase / renewal / upgrade
  IF v_order.plan_code IS NOT NULL THEN
    SELECT duration_days INTO v_duration
    FROM public.plans
    WHERE code = v_order.plan_code;

    IF v_duration IS NULL OR v_duration <= 0 THEN
      IF v_order.plan_code = 'weekly' THEN
        v_duration := 7;
      ELSIF v_order.plan_code = 'quarterly' THEN
        v_duration := 90;
      ELSE
        v_duration := 30;
      END IF;
    END IF;

    -- Default: label (plan/currency/amount/metadata) comes from this order
    v_label_plan := v_order.plan_code;
    v_label_currency := v_order.currency;
    v_label_amount := v_order.amount_paise;
    v_label_meta := jsonb_build_object(
      'provider_order_id', p_provider_order_id,
      'payment_order_id', v_order.id,
      'mode', v_order.mode
    );

    IF v_has_sub AND (v_existing_sub.status IN ('active', 'trialing')) AND v_existing_sub.current_period_end IS NOT NULL THEN
      v_period_start := coalesce(v_existing_sub.current_period_start, now());

      -- Which order produced the current label?
      v_prev_order_id := NULL;
      IF (v_existing_sub.metadata->>'payment_order_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        v_prev_order_id := (v_existing_sub.metadata->>'payment_order_id')::uuid;
      END IF;

      IF v_prev_order_id IS NOT NULL AND v_prev_order_id = v_order.id THEN
        -- This order already produced the current subscription state: never extend twice
        v_new_end := v_existing_sub.current_period_end;
      ELSE
        -- Different order stacked on an active plan: period extends from max(current_period_end, now)
        v_base_time := greatest(v_existing_sub.current_period_end, now());
        v_new_end := v_base_time + (v_duration * interval '1 day');
        -- Never shorten existing period
        IF v_new_end < v_existing_sub.current_period_end THEN
          v_new_end := v_existing_sub.current_period_end;
        END IF;

        -- plan_id/currency/amount/metadata are written only from the NEWER order (by created_at).
        -- Missing/unknown previous-order metadata or equal timestamps keep the existing label.
        v_prev_order_created := NULL;
        IF v_prev_order_id IS NOT NULL THEN
          SELECT created_at INTO v_prev_order_created
          FROM public.payment_orders
          WHERE id = v_prev_order_id
            AND user_id = p_user_id;
        END IF;

        IF v_prev_order_created IS NULL OR NOT (v_order.created_at > v_prev_order_created) THEN
          v_label_plan := v_existing_sub.plan_id;
          v_label_currency := v_existing_sub.currency;
          v_label_amount := v_existing_sub.amount;
          v_label_meta := v_existing_sub.metadata;
        END IF;
      END IF;
    ELSE
      -- Expired or no previous subscription: period end = now + duration, label from this order
      v_period_start := now();
      v_new_end := now() + (v_duration * interval '1 day');
    END IF;

    -- Grant subscription entitlement FIRST
    INSERT INTO public.subscriptions (
      user_id,
      plan_id,
      provider,
      currency,
      amount,
      status,
      current_period_start,
      current_period_end,
      cancel_at_period_end,
      metadata,
      updated_at
    ) VALUES (
      p_user_id,
      v_label_plan,
      v_order.provider,
      v_label_currency,
      v_label_amount,
      'active',
      v_period_start,
      v_new_end,
      false,
      v_label_meta,
      now()
    )
    ON CONFLICT (user_id) DO UPDATE SET
      plan_id = EXCLUDED.plan_id,
      currency = EXCLUDED.currency,
      amount = EXCLUDED.amount,
      status = 'active',
      current_period_start = EXCLUDED.current_period_start,
      current_period_end = EXCLUDED.current_period_end,
      cancel_at_period_end = false,
      metadata = EXCLUDED.metadata,
      updated_at = now()
    RETURNING * INTO v_sub;

    -- Also extend active unexpired add-on credits to match newly extended subscription period
    UPDATE public.user_addon_credits
    SET expires_at = v_new_end
    WHERE user_id = p_user_id
      AND expires_at >= now()
      AND sets_remaining > 0;

    -- Entitlement grant succeeded: ONLY NOW mark the order as paid
    UPDATE public.payment_orders
    SET status = 'paid',
        paid_at = coalesce(paid_at, now())
    WHERE id = v_order.id
    RETURNING * INTO v_order;

    RETURN jsonb_build_object(
      'success', true,
      'is_pro', true,
      'fulfilled_from_status', v_prior_status,
      'type', 'plan',
      'plan_code', v_order.plan_code,
      'order_id', v_order.id,
      'period_end', v_sub.current_period_end
    );
  END IF;

  -- 10. Live Fulfillment Path B: Add-on pack purchase
  IF v_order.addon_code IS NOT NULL THEN
    SELECT sets, validity_days INTO v_sets, v_validity
    FROM public.addon_packs
    WHERE code = v_order.addon_code;

    IF v_sets IS NULL OR v_sets <= 0 THEN
      IF v_order.addon_code = 'addon_30' THEN
        v_sets := 30;
      ELSIF v_order.addon_code = 'addon_60' THEN
        v_sets := 60;
      ELSE
        v_sets := 10;
      END IF;
    END IF;

    -- Active subscription check (v_existing_sub already locked at step 2)
    IF NOT v_has_sub OR v_existing_sub.status NOT IN ('active', 'trialing') OR v_existing_sub.current_period_end IS NULL OR v_existing_sub.current_period_end <= now() THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'PRO_REQUIRED',
        'error', 'Active Pro subscription required to activate add-on credits'
      );
    END IF;

    v_new_end := v_existing_sub.current_period_end;

    -- Grant add-on credit entitlement FIRST
    INSERT INTO public.user_addon_credits (
      user_id,
      pack_code,
      sets_total,
      sets_remaining,
      expires_at,
      order_id,
      created_at
    ) VALUES (
      p_user_id,
      v_order.addon_code,
      v_sets,
      v_sets,
      v_new_end,
      v_order.id,
      now()
    )
    ON CONFLICT (order_id) WHERE order_id IS NOT NULL DO NOTHING
    RETURNING * INTO v_credit;

    IF NOT FOUND THEN
      SELECT * INTO v_credit
      FROM public.user_addon_credits
      WHERE order_id = v_order.id;
    END IF;

    -- Entitlement grant succeeded: ONLY NOW mark the order as paid
    UPDATE public.payment_orders
    SET status = 'paid',
        paid_at = coalesce(paid_at, now())
    WHERE id = v_order.id
    RETURNING * INTO v_order;

    RETURN jsonb_build_object(
      'success', true,
      'is_pro', false,
      'fulfilled_from_status', v_prior_status,
      'type', 'addon',
      'addon_code', v_order.addon_code,
      'order_id', v_order.id,
      'sets_granted', v_sets,
      'credit_id', v_credit.id,
      'expires_at', v_credit.expires_at
    );
  END IF;

  RETURN jsonb_build_object(
    'success', false,
    'code', 'ORDER_ITEM_MISSING',
    'error', 'Order contains neither plan_code nor addon_code'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fulfil_payment_order(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fulfil_payment_order(text, uuid, text) TO service_role;

COMMIT;

-- Read-only check, before and after (the md5 must be d65f3393fd7a4c36b0f42c447bd3eba5 both times):
--   SELECT md5(prosrc) FROM pg_proc WHERE proname = 'fulfil_payment_order';
--
-- ROLLBACK: none in production, where this was running before the file was written and undoing it would stop promo codes.
-- On a database built from the repo:
--   Re-run the fulfil_payment_order definition and its grants from 20261115a_autorenew.sql, then
--   ALTER TABLE public.promo_codes DROP CONSTRAINT promo_codes_percent_check, ADD CONSTRAINT promo_codes_percent_check CHECK (percent IN (10, 15, 20, 30, 40, 50));
--   ALTER TABLE public.subscriptions DROP CONSTRAINT subscriptions_provider_check, ADD CONSTRAINT subscriptions_provider_check CHECK (provider IN ('razorpay', 'stripe', 'manual'));
