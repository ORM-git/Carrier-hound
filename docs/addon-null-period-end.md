# Add-on purchase for accounts with a NULL `current_period_end`

Status: **deferred, not rejected** (owner decision, 23 Dec 2026). Nothing here is built. This file exists so the
next person does not rediscover that loosening the route gate on its own is a trap.

## The disagreement

Two functions read the same subscription column and disagree about what NULL means.

- `src/lib/billing/serverEntitlement.ts:146-157` - entitlement. `if (!periodEnd || periodEnd > now)` counts a NULL
  period end as **paid**. A comp or lifetime account (status `active`, no period end) reads as Pro everywhere: the
  feed, the view, the AI routes, the settings badge.
- `src/app/api/billing/razorpay/order/route.ts:182` - add-on purchase eligibility. `if (!sub.current_period_end) return false;`
  counts the same row as **not eligible**, with the comment at `:166-168` stating it is matching the fulfilment SQL.

So a comp account is Pro and cannot buy add-on credits. Today the failure is a refused purchase
(`PRO_REQUIRED` before any money moves), which is why it is cheap to leave alone and why it must not be fixed
halfway.

## Why the route gate alone cannot be changed

`public.fulfil_payment_order` refuses a NULL period end too, and it refuses **after** the payment is taken:

```sql
-- supabase/schema.generated.sql:7898 (same guard at :8316 and :9774)
IF v_existing_sub IS NULL OR v_existing_sub.status NOT IN ('active', 'trialing')
   OR v_existing_sub.current_period_end IS NULL OR v_existing_sub.current_period_end <= now()
THEN RETURN jsonb_build_object('success', false, 'code', 'PRO_REQUIRED',
     'error', 'Active Pro subscription required to activate add-on credits');
```

Source of that guard: `supabase/migrations/20261113a_addon_credit_expiry_subscription_sync.sql:284`, restated in
`20261114a_payment_plan_stack_guard.sql:338` and `20261115a_autorenew.sql:1173`. `:292` then ties the add-on's
`expires_at` to that same period end.

Loosening `razorpay/order/route.ts:182` without touching this turns a blocked purchase into a charged order whose
fulfilment refuses to grant the sets: money in, nothing out, and the reader has to be refunded by hand.

## What a complete fix looks like - three parts, one PR

1. **Route gate** - `src/app/api/billing/razorpay/order/route.ts:180-185` (`checkAddonEligibility`): treat a NULL
   period end as eligible when status is `active`/`trialing`, matching `serverEntitlement.ts:148`. Update the
   comment at `:166-168` so it no longer claims to mirror the SQL it now deliberately differs from.
2. **Fulfilment guard** - `public.fulfil_payment_order` in a new migration: same rule as (1). This is the money
   path; it must land in the same PR, not after.
3. **Expiry anchor for a NULL period end** - `:292` (`v_new_end := v_existing_sub.current_period_end`) has nothing
   to attach to when the period end is NULL. Recommendation: anchor to `now() + pack.validity_days` (60 days,
   `ADDON_PACK_DEFINITIONS` in `src/lib/billing/quota.ts:72-100`) instead of to a subscription end that does not
   exist. A comp account has no period to expire the credits against, so the pack's own validity is the honest
   clock.

Tests the PR must carry: a comp account (status `active`, `current_period_end` NULL) completes an add-on order,
fulfilment grants the sets, and the credit's `expires_at` lands at now + `validity_days`; plus a regression that an
expired dated account is still refused at both gates.

## Why it is deferred

The population served is comp and lifetime rows - a handful, and not buyers. The cost is a migration on the payment
path plus a new expiry-anchor concept, landing in a week when the owner cannot review it. A refused purchase that
nobody has asked for is the cheaper of the two risks. Revisit when the payment path is being touched anyway.

## Related, and deliberately not part of this

`src/lib/billing/quota.ts` plan resolution used to hand an unrecognised `plan_id` the monthly allowance. That is a
separate, non-financial fix (fail closed to weekly, log when it fires) and does not touch the payment path.
