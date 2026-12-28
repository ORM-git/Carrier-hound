# Payments flow map (subscription state and access gating)

Status: read-only map of the code on `main` at 6ccbb34c, made in a time-boxed (~45 min) read. Nothing here changes
behaviour. Offline tests that pin the current behaviour: `tests/payments/razorpayFlow.test.ts`.
Where something was unclear it is listed under **Owner questions**, not guessed.

## 1. Where subscription state lives

One table: `public.subscriptions` (one row per user; reads take the newest by `created_at`). Fields that matter:
`status`, `plan_id`, `current_period_end`, `grace_period_end`, `cancel_at_period_end`, `subscription_id`
(the bound Razorpay mandate), and `metadata` (`mode`, `last_event_time` watermark, `initial_payment_id`,
`pending_subscription_id`, `cancel_at_cycle_end`). Webhook dedupe: `public.webhook_events.event_id`.

## 2. States

`SubscriptionStatus` in `src/lib/billing/types.ts`: `none | active | trialing | in_grace_period | past_due |
canceled | unpaid | loading | unknown` (`loading`/`unknown` are client-only).

Values actually written by server code read here:

| Status | Written by |
| --- | --- |
| `active` | `fulfil_subscription_renewal` (subscription.activated / .charged), `fulfil_payment_order` (one-time order) |
| `in_grace_period` (+ `grace_period_end = now() + 7 days`) | `handle_subscription_lifecycle_event` on `subscription.pending` |
| `past_due` (+ `grace_period_end = NULL`) | `handle_subscription_lifecycle_event` on `subscription.halted` / `subscription.past_due` |
| status unchanged, `cancel_at_period_end = true` | lifecycle RPC on `subscription.cancelled` / `.canceled` / `.completed` / `.paused`; also the `cancel` action of `billing-razorpay-subscription` |
| status unchanged, `cancel_at_period_end = false` | lifecycle RPC on `subscription.resumed` |
| `canceled` | only the browser helper `cancelSubscription()` in `src/lib/billing/subscription.ts` (see Q4) |

`trialing` and `unpaid` are read but no writer was found in this pass.

## 3. Who grants access (the gate)

`getServerEntitlement(userId)` in `src/lib/billing/serverEntitlement.ts` is the server source of truth. It reads only
`subscriptions` with the service role:

* `in_grace_period` and `grace_period_end > now` -> Pro (`inGracePeriod: true`).
* `active` or `trialing` and (`current_period_end` is null or `> now`) -> Pro.
* Anything else, no row, or any error -> Free.

`cancel_at_period_end` is **not** read by the gate. A cancelled subscription stays Pro only because its status stays
`active` until `current_period_end` passes. `past_due` is Free immediately, even with paid time left.

Server routes and handlers that call it:

| Caller | Purpose |
| --- | --- |
| `src/app/api/jobs/pro/route.ts`, `jobs/recommended`, `jobs/search`, `jobs/top10`; `netlify/functions/jobs-top10.ts` | Pro-only feed data |
| `src/lib/ai/serviceHandler.ts`, `src/lib/interview-pack/handler.ts`, `src/lib/skill-what-if/handler.ts` | Pro AI tools (DI seam: `deps.getServerEntitlement`) |
| `src/lib/billing/quota.ts` `getPlanQuota`, `src/lib/billing/consume.ts` | plan quota for resume tailor / cover letter |
| `netlify/functions/billing-razorpay-order.ts`, `src/app/api/billing/razorpay/order/route.ts`, `billing-razorpay-subscription.ts` | stop a second purchase while already Pro |

Client side: `getProAccessStatus()` in `src/lib/billing/subscription.ts` runs the same query through the browser
Supabase client (with retry and a 60 s cache) for UI pages (`jobs`, `pricing`, `profile`, `radar`, `resume`,
`tracker`, `UserMenu`, ...). It drives display only; the server gate above is what protects data.

## 4. Where webhook events change state

Live route: `src/app/api/billing/razorpay/webhook/route.ts`. The Netlify function and its `netlify.toml` redirect are gone - that host serves the static export and 404s on every function path, so the redirect pointed at something no request could reach.
(`createHandler(deps: BillingWebhookDeps)`). The handler verifies the HMAC signature, then only forwards to SQL RPCs
(`supabase/migrations/20261115a_autorenew.sql`, `20261120b_autorenew_paused_resumed.sql`):

| Event | Handler path | State change |
| --- | --- | --- |
| any `subscription.*` while `NEXT_PUBLIC_AUTORENEW_ENABLED !== "true"` | 200 `ignored: AUTORENEW_DISABLED` | none |
| `subscription.activated`, `subscription.charged` | `fulfil_subscription_renewal(sub_id, payment_id, mode, amount, ts)` | `active`, period extended from `public.plans`; RPC dedupes on payment id (`already_processed`); unbound mandate -> `ignored` + `retireUnentitledMandate` (cancel + refund record) |
| `subscription.pending/halted/past_due/cancelled/canceled/completed/paused/resumed` | `webhook_events` dedupe check, then `handle_subscription_lifecycle_event` | see the table in section 2; out-of-order events (timestamp watermark) are `ignored` |
| `order.paid`, `payment.captured` | dedupe (retried if the order is still unpaid), then `fulfil_payment_order` | one-time plan: `active` with a period end |
| `payment.failed`, `refund.*`, anything else | insert into `webhook_events`, 200 `ignored` | **none** |

Other writers: `billing-razorpay-verify` (checkout return, calls `fulfil_payment_order`) and
`billing-razorpay-subscription` (create a pending mandate in metadata; the `cancel` action calls the Razorpay cancel
API, then sets `cancel_at_period_end`).

Idempotency as the code stands: lifecycle events are deduped in the handler by `webhook_events.event_id`. Paid
subscription events have **no** handler pre-check and rely on the RPC's payment-id match. For other events a
duplicate insert error is ignored, and both deliveries return 200.

## 5. Owner questions

1. **payment.failed does nothing.** No grace or dunning starts from it. Grace starts only on `subscription.pending`.
   `processFailedRenewalDunning()` (`src/lib/billing/dunning.ts`) would set a 7-day grace period, but nothing calls it.
   Is that intended, or should something call it?
2. **Migrations marked "NOT APPLIED" - half answered 28 Dec 2026.** `20261115a_autorenew.sql` **is** in
   `public.schema_migrations` (applied 2026-11-14, ledger sha `ef6bb8b2...`), so the functions it creates are live
   and its header no longer says NOT APPLIED. `20261120b_autorenew_paused_resumed.sql` has **no ledger row** and
   still says `Status: NOT APPLIED`; if it really is unapplied, every `subscription.*` webhook with auto-renew on
   that needs `handle_subscription_lifecycle_event` would hit an RPC error (500). That half is still open.
3. **past_due cuts paid time.** `subscription.halted` / `past_due` makes the user Free at once, even with
   `current_period_end` in the future. Is that the intended policy?
4. **Browser `cancelSubscription()`.** It writes `status: "canceled"` straight from the browser client, which would
   end access immediately rather than at period end. Is it dead code, and does RLS block the write?
5. **Two webhook implementations.** `src/app/api/billing/razorpay/webhook/route.ts` (edge, 1,134 lines) duplicates the
   Netlify function. The redirect `force = true` means the Netlify one serves production. Should the Next route be
   kept in sync, or retired?
6. **`trialing` / `unpaid`.** The gate and types accept them, but no writer was found. Are they still needed?
7. **Gate ignores `cancel_at_period_end` and the plan.** Entitlement is status + dates only. Confirm that is the
   intended single source of truth.
