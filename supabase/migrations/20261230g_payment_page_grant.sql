-- 20261230g_payment_page_grant.sql
-- Status: NOT APPLIED - staged for the keeper. Two new functions; no table, column, index or existing function changes.
-- Record after applying: node scripts/record-migration.cjs 20261230g_payment_page_grant.sql
--
-- Why: a Razorpay Payment Page payment has no payment_orders row, so the buyer gets nothing. The row and its grant land
-- in one transaction here, so the pending-mandate read and the order sweep never see the row at 'created'.
-- To grant a held payment by hand (null for the order id when it has none; running it twice grants once):
--   select public.fulfil_payment_page_payment('pay_XXXX', 'order_XXXX', '<user id>', 79900, 'INR', null, 'live');
--
-- Rollback: unset RAZORPAY_PAGE_ACCOUNT_FIELD first, then
--   DROP FUNCTION IF EXISTS public.fulfil_payment_page_payment(text, text, uuid, integer, text, text, text);
--   DROP FUNCTION IF EXISTS public.payment_page_accounts(text[]);

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.fulfil_payment_order(text, uuid, text)') IS NULL THEN
    RAISE EXCEPTION 'Precondition failed: public.fulfil_payment_order(text, uuid, text) does not exist';
  END IF;
  -- "One payment, one grant" rests on this index, so its absence stops the migration.
  IF to_regclass('public.payment_orders_provider_payment_id_key') IS NULL THEN
    RAISE EXCEPTION 'Precondition failed: unique index payment_orders_provider_payment_id_key does not exist (20261210a)';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.payment_page_accounts(p_emails text[])
RETURNS TABLE(email text, user_id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '5s'
AS $$
BEGIN
  -- Unconfirmed addresses never match: anyone can sign up with an address they do not own.
  RETURN QUERY
  SELECT lower(u.email)::text, u.id
  FROM auth.users u
  WHERE lower(u.email) = ANY (p_emails)
    AND u.email_confirmed_at IS NOT NULL
    AND u.deleted_at IS NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.fulfil_payment_page_payment(
  p_payment_id text,
  p_order_id text,
  p_user_id uuid,
  p_amount_paise integer,
  p_currency text,
  p_method text,
  p_expected_mode text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '15s'
AS $$
DECLARE
  v_ref text;
  v_plans text[];
  v_days int;
  v_order record;
  v_sub record;
  v_res jsonb;
BEGIN
  IF p_payment_id IS NULL OR p_payment_id !~ '^pay_[A-Za-z0-9]+$' OR p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_INPUT');
  END IF;
  IF p_expected_mode IS NULL OR p_expected_mode NOT IN ('test', 'live') THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_EXPECTED_MODE');
  END IF;
  v_ref := COALESCE(NULLIF(btrim(p_order_id), ''), p_payment_id);

  PERFORM pg_advisory_xact_lock(hashtext(p_user_id::text));

  -- A payment that already has a row ends here, whichever account it went to. The unique index stops a race.
  SELECT * INTO v_order
  FROM public.payment_orders
  WHERE provider_payment_id = p_payment_id OR provider_order_id IN (v_ref, p_payment_id)
  ORDER BY (provider_payment_id = p_payment_id) DESC NULLS LAST
  LIMIT 1;
  IF FOUND THEN
    IF v_order.status <> 'paid' OR v_order.metadata->>'source' IS DISTINCT FROM 'razorpay_payment_page' THEN
      RETURN jsonb_build_object('success', false, 'code', 'NOT_A_PAGE_PAYMENT');
    END IF;
    UPDATE public.failed_events
    SET status = 'replayed', last_attempt_at = now()
    WHERE source = 'razorpay_payment_page' AND event_id = p_payment_id AND status = 'pending';
    RETURN jsonb_build_object('success', true, 'already_paid', true, 'order_id', v_order.id,
      'user_id', v_order.user_id, 'plan_code', v_order.plan_code);
  END IF;

  -- The amount is the only thing that names the plan.
  SELECT array_agg(code), max(duration_days) INTO v_plans, v_days
  FROM public.plans
  WHERE is_active AND price_paise = p_amount_paise;

  IF upper(COALESCE(p_currency, '')) <> 'INR' OR COALESCE(cardinality(v_plans), 0) <> 1 THEN
    RETURN jsonb_build_object('success', false, 'code', 'AMOUNT_MATCHES_NO_PLAN');
  END IF;

  BEGIN
    INSERT INTO public.payment_orders (
      user_id, provider, provider_order_id, plan_code, amount_paise, currency, status, mode, metadata,
      provider_payment_id, provider_payment_method, provider_amount_paise
    ) VALUES (
      p_user_id, 'razorpay', v_ref, v_plans[1], p_amount_paise, 'INR', 'created', p_expected_mode,
      jsonb_build_object('source', 'razorpay_payment_page'),
      p_payment_id, p_method, p_amount_paise
    );

    IF EXISTS (SELECT 1 FROM public.blocked_users WHERE user_id = p_user_id) THEN
      v_res := jsonb_build_object('success', false, 'code', 'USER_BANNED');
    ELSE
      -- Our checkout refuses these before it charges. The page cannot, so a person decides.
      SELECT s.subscription_id, s.status, s.cancel_at_period_end, s.current_period_end, p.duration_days
      INTO v_sub
      FROM public.subscriptions s
      LEFT JOIN public.plans p ON p.code = s.plan_id
      WHERE s.user_id = p_user_id
      FOR UPDATE OF s;

      IF v_sub.subscription_id IS NOT NULL AND NOT COALESCE(v_sub.cancel_at_period_end, false)
         AND v_sub.status IN ('active', 'trialing', 'in_grace_period', 'past_due', 'pending', 'halted', 'paused') THEN
        v_res := jsonb_build_object('success', false, 'code', 'ACTIVE_MANDATE');
      ELSIF v_sub.status IN ('active', 'trialing') AND v_sub.current_period_end IS NULL THEN
        v_res := jsonb_build_object('success', false, 'code', 'PLAN_HAS_NO_END_DATE');
      ELSIF v_sub.status IN ('active', 'trialing') AND v_sub.current_period_end > now()
            AND COALESCE(v_sub.duration_days, 2147483647) > v_days THEN
        v_res := jsonb_build_object('success', false, 'code', 'LONGER_PLAN_ACTIVE');
      ELSE
        v_res := public.fulfil_payment_order(v_ref, p_user_id, p_expected_mode);
      END IF;
    END IF;

    IF NOT COALESCE((v_res->>'success')::boolean, false) THEN
      RAISE EXCEPTION USING ERRCODE = 'PPG01', MESSAGE = 'payment page payment not granted';
    END IF;
  EXCEPTION WHEN SQLSTATE 'PPG01' THEN
    -- Undoes the row: a payment that was not granted leaves nothing in payment_orders.
    RETURN COALESCE(v_res, '{}'::jsonb) || jsonb_build_object('success', false);
  END;

  -- A held payment that has now been granted leaves the queue.
  UPDATE public.failed_events
  SET status = 'replayed', last_attempt_at = now()
  WHERE source = 'razorpay_payment_page' AND event_id = p_payment_id AND status = 'pending';

  RETURN v_res || jsonb_build_object('user_id', p_user_id, 'plan_code', v_plans[1], 'already_paid', false);
END;
$$;

REVOKE ALL ON FUNCTION public.payment_page_accounts(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_page_accounts(text[]) TO service_role;
REVOKE ALL ON FUNCTION public.fulfil_payment_page_payment(text, text, uuid, integer, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fulfil_payment_page_payment(text, text, uuid, integer, text, text, text) TO service_role;

COMMIT;
