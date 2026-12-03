# Payments flow map (Razorpay) - as the code reads on main @ 6ccbb34c

Read-only map for Row 5. Nothing here changes billing code, webhooks, flags or Razorpay config.
Offline tests that pin this behaviour: `tests/payments/razorpayWebhookFlow.test.ts`.

## 1. Subscription states

Stored in `public.subscriptions` (one row per user is read: newest `created_at`). Columns that decide access:
`status`, `current_period_end`, `grace_period_end`, `cancel_at_period_end`, `subscription_id` (bound mandate).

| `status` | Set by | Access (`getServerEntitlement`) |
| --- | --- | --- |
| `active` | `fulfil_subscription_renewal` RPC (paid cycle), `fulfil_payment_order` RPC (one-time plan) | Pro while `current_period_end` is null or in the future |
| `trialing` | (no writer found in the webhook path) | same as `active` |
| `in_grace_period` | lifecycle RPC on `subscription.pending` (+7 days); also `processFailedRenewalDunning` (no caller, see Q4) | Pro while `grace_period_end` is in the future |
| `past_due` | lifecycle RPC on `subscription.halted` / `subscription.past_due` (grace cleared) | **not Pro** |
| `canceled` | legacy client `cancelSubscription()` in `src/lib/billing/subscription.ts` (no caller found) | not Pro |
| anything else / no row | - | not Pro (Free) |

`cancel_at_period_end` does not change `status`; access ends because `current_period_end` passes.

## 2. Where access is checked (reads subscription state)

Single server source of truth: `src/lib/billing/serverEntitlement.ts` `getServerEntitlement(userId)`.

| Caller | Use |
| --- | --- |
| `src/app/api/jobs/pro/route.ts` | Pro job detail gate |
| `src/app/api/jobs/recommended/route.ts`, `jobs/search/route.ts`, `jobs/top10/route.ts` | Free vs Pro feed shaping |
| `src/lib/ai/serviceHandler.ts` | AI tool gating (injectable dep) |
| `src/lib/billing/quota.ts`, `src/lib/billing/consume.ts` | Quota / credit consumption |
| `src/lib/interview-pack/handler.ts`, `src/lib/skill-what-if/handler.ts` | Feature gates |
| `src/app/api/billing/razorpay/order/route.ts` | Add-on eligibility: reads `subscriptions` directly (active/trialing + future period end; grace is **not** eligible), falls back to `getServerEntitlement` |
| `src/app/api/billing/razorpay/subscription/route.ts` | Blocks a new mandate when one is active-and-valid or `in_grace_period` with a `sub_` id |

Client pages (`src/lib/billing/subscription.ts` `getProAccessStatus`, `getUserSubscription`) mirror the same
rules for display, with a client cache; they are not an enforcement point.

## 3. Where webhook events change state

`src/app/api/billing/razorpay/webhook/route.ts` (edge). Order of gates for every event:
`NEXT_PUBLIC_BILLING_ENABLED` -> secret configured -> key mode (`rzp_test_` / `rzp_live_`) -> signature
(HMAC over raw bytes) -> JSON -> event id (header `x-razorpay-event-id`, else payload id, else derived) ->
**`subscription.*` dormancy gate** (`NEXT_PUBLIC_AUTORENEW_ENABLED` must be `"true"`, else 200 `ignored`,
nothing recorded) -> Supabase admin.

| Event | Path | State change | Idempotency |
| --- | --- | --- | --- |
| `subscription.activated`, `subscription.charged` | mode / provider / ban pre-checks, then RPC `fulfil_subscription_renewal` | `status='active'`, period extended by plan days, cancel/grace cleared (older payments keep lifecycle state) | **No `webhook_events` pre-check**; RPC returns `already_processed` for a seen `payment_id`. Receipt upserted after. |
| `subscription.pending` | RPC `handle_subscription_lifecycle_event` | `in_grace_period`, `grace_period_end = now()+7d` | `webhook_events` pre-check, then out-of-order watermark in RPC |
| `subscription.halted`, `subscription.past_due` | same RPC | `past_due`, grace cleared | same |
| `subscription.cancelled` / `canceled` / `completed` / `paused` | same RPC | `cancel_at_period_end = true`, status unchanged | same |
| `subscription.resumed` | same RPC | `cancel_at_period_end = false` | same |
| `order.paid`, `payment.captured` | order/user checks, RPC `fulfil_payment_order` | one-time plan / add-on grant | `webhook_events` pre-check (re-runs if order still unpaid) |
| anything else (`payment.failed`, `refund.*`, ...) | upsert into `webhook_events` | **none** | upsert on `event_id` |

Lifecycle SQL: `supabase/migrations/20261115a_autorenew.sql`, replaced for paused/resumed by
`supabase/migrations/20261120b_autorenew_paused_resumed.sql` (its header says `Status: NOT APPLIED`).
Unbound mandates (subscription id not the user's bound one) return `ignored: UNBOUND_MANDATE`, 200.

Other writers: `src/app/api/billing/razorpay/verify/route.ts` (client-side checkout verify -> `fulfil_payment_order`),
`src/lib/billing/subscriptionCancellation.ts` (user cancel: Razorpay cancel at cycle end, then
`cancel_at_period_end = true`, fails closed).

## 4. Owner questions (behaviour asserted as-is in the tests, not changed)

1. **`payment.failed` does nothing.** It is recorded and ignored; no grace, no denial. Grace only starts when
   Razorpay sends `subscription.pending`. Intended?
2. **`subscription.halted` / `past_due` deny immediately**, even inside an already-paid `current_period_end`
   (status `past_due` is never Pro). Should paid time run out first?
3. **Paid-cycle replay** relies only on the RPC's `payment_id` guard (no `webhook_events` pre-check, unlike the
   lifecycle and order paths). OK, or add the pre-check?
4. **`processFailedRenewalDunning`** (`src/lib/billing/dunning.ts`) has no caller; it also updates every
   subscription row of the user by `user_id`. Dead code or a missing wire-up?
5. **Auto-renew off** (`NEXT_PUBLIC_AUTORENEW_ENABLED` not `"true"`): `subscription.activated/charged` are
   acknowledged with 200 and **not recorded**; a real charge in that state would grant nothing and leave no
   receipt row. Is that the desired dormant behaviour?
6. Webhook response `isPro` is `false` for every test-mode grant (it is `serverMode === "live" && ...`).
   Display-only, but confusing in test runs.
7. Are `20261115a_autorenew.sql` and `20261120b_autorenew_paused_resumed.sql` applied in production? Both
   file headers still say `Status: NOT APPLIED` (may just be stale). Without 20261120b, `paused` / `resumed`
   get `INVALID_EVENT_TYPE` (400) from the 20261115a RPC.
8. Legacy `cancelSubscription()` sets `status='canceled'` from the client (instant loss of access) and has no
   caller; remove later?
