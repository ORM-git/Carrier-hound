# Payment reconciliation report (Backend sheet row: Payment Reconciliation)

Status: read-only report. Not scheduled, not run by CI, no writes, no payment-provider call.
Payments stay off; this changes nothing about checkout.

See also: [coupon-design.md](coupon-design.md). A discounted order would need list price and discount recorded next to `amount_paise` (design note only, nothing implemented).

Run (owner, with service-role env): `npx tsx scripts/report-payment-reconciliation.ts --stale-created-hours <n>`
Exit 0 = no findings, 1 = findings, 2 = env or argument missing.

## What it checks (DB orders vs DB entitlements)

- `paid_plan_order_without_subscription`: a paid plan order whose user has no `subscriptions` row.
- `paid_addon_order_without_credit`: a paid add-on order with no `user_addon_credits` row whose
  `order_id` is that order (the link and unique index come from 20261103c).
- `credit_linked_to_unpaid_order`: a credit row whose order is not `paid`.
- `credit_user_mismatch`: a credit row whose `user_id` differs from the `user_id` of the order it
  points at.
- `stale_created_order`: an order still `created` after N hours. N is a required argument with no
  default (owner to confirm).
- `live_plan_without_paid_order`: a plan that gives access now with no hand grant, free code or paid plan order behind
  it. More `active` rows than paid orders is expected and is not a finding: a hand grant has no order, and a one-time
  plan keeps `active` after its end date, when it no longer gives access.

Pieces: `src/lib/billing/reconcile.ts` (pure logic), `scripts/report-payment-reconciliation.ts`
(GET-only reader), `scripts/test-payment-reconciliation.ts` (offline, registered).

## Reading

Reads are GET with `order=id.asc` (stable primary-key order) and `Prefer: count=exact`. The reader keeps
paging until it has read the server-reported total, so a server row cap below the page size does not
end the read early, and it fails (exit 2) if the row count changed during the read. This reduces, but
does not remove, the chance of distortion from concurrent changes: there is no snapshot, so a
changing table can still need a rerun.

## What it does NOT do (unproven or owner work)

- No comparison with the provider's settlement records (no Razorpay API call). A payment the
  provider has but the DB never recorded is not detectable here.
- `subscriptions` is one row per user, so it cannot show that every past plan order extended the
  period; only that a row exists. Checking plan or period against the latest order is not done.
- Credit linkage is checked for user, not for quantity (the credit row's quantity is not compared
  with the add-on pack). Plan or status of the subscription is not compared with the order.
- Never run against live data by this change. Whether the live tables match the migrations is
  unproven. No schedule or alert is wired (owner decision).

## Daily check against Razorpay

`scripts/check-payments-with-provider.ts` compares Razorpay's payments of the last 3 days with our records. It reads
only (`src/lib/billing/providerCheck.ts` holds the rules), and a person repairs. It runs in
`dunning-dispatch-cron.yml` only when the repository variable `PAYMENT_CHECK_ENABLED` is `true`. The default is off.

- `PAID_NOT_RECORDED`: Razorpay took the money and we have no record of the payment. A webhook did not land.
- `PAID_BUT_ORDER_OPEN`: Razorpay took the money and our order is not `paid`.
- `AMOUNT_DIFFERS`: Razorpay took another amount than our order says.
- `RECORDED_NOT_PAID`: our order is `paid` and Razorpay shows no payment for it.

A payment less than one hour old is not reported as missing. A missing key gives a `SKIP` line that names it, with exit 0:
a skipped run proves nothing. Exit 1 = findings, exit 2 = a read failed. A deleted account shows as
`PAID_NOT_RECORDED`, because its order is deleted with it. A mandate that ended with no payment is not checked.

The same run compares every auto-renew mandate at Razorpay with our plan rows (`src/lib/billing/mandateCheck.ts`), so a
webhook that never landed shows up the next day. It is behind the same switch.

- `MANDATE_NOT_RECORDED`: Razorpay can charge a mandate that no plan of ours names.
- `MANDATE_WITHOUT_ACCOUNT`: Razorpay can charge a mandate whose account was deleted.
- `ENDED_HERE_LIVE_AT_RAZORPAY`: our plan has ended and Razorpay can still charge. A plan set to end is judged one day
  after its paid period.
- `PAID_PERIOD_NOT_GRANTED`: Razorpay took a renewal and our plan ends at least three days before the period it paid for.
- `FAILED_CHARGE_NOT_RECORDED`: the last charge failed at Razorpay and our plan is still `active`.
- `ENDED_AT_RAZORPAY_LIVE_HERE`: Razorpay ended the mandate and our plan still says that it renews.
- `MANDATE_NOT_AT_RAZORPAY`: our plan renews on a mandate that Razorpay does not list.

Test-mode rows are left out, and so is anything less than one hour old. `FAILED_CHARGE_NOT_RECORDED` and
`MANDATE_NOT_AT_RAZORPAY` have no time to go by, so one caught in the minute of a change clears on the next run. A plan
set to end that Razorpay will still renew is not seen until its period is over: Razorpay's list does not say that a
cancellation is scheduled.

## Boundary with provider incident flags

- This report stays DB orders vs DB entitlements only.
- Separately, verified Razorpay `refund.*`, `payment.dispute.*` and `payment.failed` webhooks are now
  flagged in `failed_events` as source `razorpay_payment_incident`.
  - They are record-only: never replayed, never dead-lettered, and no order, access or refund change.
  - Owners read them through the existing admin `GET /api/admin/replay?source=razorpay_payment_incident`.
- `payment.failed` covers only failures Razorpay reports by webhook. It is not sent for every
  authorisation-stage failure, and a later `payment.captured` can follow it.
- Neither this report nor those flags, alone or together, proves settlement reconciliation.

See also: [free-trial-design.md](free-trial-design.md). A trial row has no payment order, so it would need an explicit reconciliation rule (design note only, nothing implemented).

## Subscriptions against the provider (row 339, 2 Jan 2027)

`scripts/reconcile-subscriptions-with-provider.ts` is the third comparison. `providerCheck.ts` compares payments and
`mandateCheck.ts` compares mandates with our plan rows; neither asks what the provider says a *subscription* is, so a
`subscription.cancelled` or `subscription.charged` webhook that never landed left the row at whatever the database last
guessed, forever.

It reads Razorpay's own subscription list, compares it with our rows for plans that are open or changed in the last three
days (hand grants are skipped: nothing at the provider manages them), and splits what it finds:

- **Corrected.** The provider's record is the truth and writing it down is a record fix. Only four columns are ever
  written - `status`, `current_period_end`, `grace_period_end`, `cancel_at_period_end` - and the executor refuses any
  other column even if a caller builds one. No charge, refund, cancel, plan change or amount is ever part of this.
- **Recorded, left alone.** A person decides: `plan_differs` (a plan change is what the reader bought, not a typo),
  `provider_subscription_missing` (we hold a plan the provider does not list), `provider_read_failed` (a failed read is
  not a missing subscription), `no_provider_subscription_id`, and `provider_period_in_past` (the provider calls the
  mandate live while its own period ended - writing either half down would be a guess).

Exit codes: 0 nothing to do, 1 a disagreement a person must read, 2 a read failed so nothing is proven. `--dry-run`
prints the corrections it would write. Behind `SUBSCRIPTION_RECONCILE_ENABLED`; a missing key prints a SKIP line with its
name instead of failing.
