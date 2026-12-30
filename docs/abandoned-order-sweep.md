# Abandoned checkout sweep (payment_orders.status = 'created')

Status: built and tested offline. **Not scheduled**: the workflow step exists but is off until the owner adds the
two provider secrets and a reviewed dry run has been read (`PAYMENT_SWEEP_ENABLED`).

## The bug this closes

A reader who opens a Razorpay checkout and closes it leaves a `payment_orders` row at `status = 'created'` that
nothing ever touches. Measured on production, 21 Dec 2026: 11 such rows, the oldest 34 days old, every one with
`updated_at` equal to `created_at` or null. `cron.job` held no job that touched `payment_orders`, and the only
expire functions in `public` were `archive_expired_jobs` and `cleanup_expired_rate_limits`. The one row checked
against the live Razorpay API had `amount_paid` 0, `attempts` 0 and no payment objects: nothing had ever been
attempted.

`/pricing` reads those rows (`UnconfirmedOrdersNotice.tsx`) into a banner that said "A payment from an earlier
checkout is still being checked". Nothing was checking. The banner copy is fixed in the same change, and this
sweep retires the rows the provider proves are dead.

## What moves, and what never moves

A row moves from `created` to `expired` only when the payment provider's own answer says all of:

1. the order fetch returned 200 and its `id` equals our `provider_order_id`;
2. `status` is `created` (not `attempted`, not `paid`, not an unknown value);
3. `amount_paid` is 0;
4. `attempts` is 0;
5. `amount` and `currency` equal the row's `amount_paise` and `currency`;
6. `GET /v1/orders/{id}/payments` returned 200 with `count` 0 and no items.

Plus, on our side: `status = 'created'`, `provider = 'razorpay'`, `provider_order_id` not null, `amount_paise > 0`,
`mode` equal to the run's mode, and `created_at` older than the window (24h, passed explicitly).

Anything else is a skip with a reason code. **An order with one failed attempt is never touched**: a failed card
attempt may still be retried, and `fulfil_payment_order` refuses any order outside `('created','paid')`, so
expiring a row that is then paid would take money and grant nothing.

The write is one row at a time, with the state re-checked inside the statement:

```sql
update public.payment_orders
   set status = 'expired', updated_at = now()
 where id = $1 and provider_order_id = $2 and status = 'created' and created_at < $cutoff
returning id;
```

`updated_at` is set explicitly (the column has no default). Zero rows means the row changed under us (a webhook or
verify set it to `paid`, or the reader cancelled it); it is reported, not retried. A per-run cap (default 50)
defers the rest.

## A capture on an expired order still grants

`fulfil_payment_order` refuses anything outside `('created','paid')`. So a payment that lands after we retired a
row would take money and grant nothing. Before fulfilment, both payment paths (`/api/billing/razorpay/verify` and
the webhook) call `reopenExpiredOrderForCapture` (`src/lib/billing/expiredOrderRecovery.ts`), which reopens an
`expired` row to `created` only when:

- the row is still `expired`;
- `paid_at` is null (a granted plan order sets it);
- an add-on order has no `user_addon_credits` row for this order id;
- the provider's captured amount and currency equal the row's;
- and the update itself re-checks `status = 'expired'` and `paid_at is null`, so a concurrent grant wins.

If any of that cannot be proven, nothing is written, the payment is recorded in `failed_events` for a human, and
the route answers 409 (the webhook's non-2xx makes the provider retry). The SQL function is deliberately **not**
redefined: production's `fulfil_payment_order` carries a promo branch that no migration records (found 21 Dec
2026), so a `create or replace` written from this repo would delete it.

## Running it

```bash
# dry run: prints the decision table, writes nothing
npx tsx scripts/sweep-abandoned-payment-orders.ts --window-hours 24 --mode live

# the write
npx tsx scripts/sweep-abandoned-payment-orders.ts --window-hours 24 --mode live --apply
```

Env: `NEXT_PUBLIC_SUPABASE_URL` (or `SUPABASE_URL`), `SUPABASE_SERVICE_ROLE_KEY`, and `RAZORPAY_KEY_ID` /
`RAZORPAY_KEY_SECRET` for the mode being swept.

Output is a public log (the repo is public): order id, provider order id, age, amount, the provider's counters, the
decision and the reason. **No user id, no email, no notes, no receipt.**

Reason codes: `OK_ZERO_ATTEMPTS`, `ATTEMPT_EXISTS`, `PROVIDER_PAID`, `STATUS_UNKNOWN`, `ORDER_NOT_FOUND`,
`PROVIDER_ERROR`, `AMOUNT_MISMATCH`, `CURRENCY_MISMATCH`, `ID_MISMATCH`, `CHANGED_UNDER_US`, `DEFERRED_CAP`.

## Where it runs

`.github/workflows/dunning-dispatch-cron.yml`, as a second step in the daily billing job (04:30 UTC / 10:00 IST),
because that workflow is daily, always-on, green, and already covered by the Cloudflare fallback dispatcher with
`safety: "money"`. `db-reconciliation.yml` was the semantic fit but its scheduled runs failed on 19 and 20 Dec and
it is deliberately left on GitHub's own scheduler.

The step is gated on `vars.PAYMENT_SWEEP_ENABLED == 'true'` and `always()` (a red dunning step must not hide the
sweep). Owner steps before it can run: add `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` as repo Actions secrets
(nothing in `.github/workflows` used them before this change), then set the variable after reading a dispatch dry
run.

## Tests

`scripts/test-order-sweep.ts` (registered in `scripts/suite-runner.ts`), 44 cells. The one that matters most: an
order with one failed attempt (`status: attempted`, `attempts: 1`, a `failed` payment in the list, `amount_paid: 0`)
is skipped with `ATTEMPT_EXISTS`, and stays `created`. Others pin the paid case, the provider-404 case, the
5xx/timeout case, amount/currency/id mismatches, the 24h window, the amount-0 and no-provider-id exclusions, the
cap, the dry-run default, the write's own predicates, and the reopen/ no-double-grant rules.

`src/app/pricing/__tests__/pricing-unconfirmed-order.test.tsx` pins the banner copy: no branch may say a payment is
being checked, no age may claim the checkout "was never completed" or that nothing was added, the same sentence
renders at 30 minutes and at 30 days, the claim is absent from the component source rather than merely unreachable,
and "Check again" is not offered outside the window.

Why the banner never claims non-completion (22 Dec 2026): that sentence needs the provider's own guard - zero
attempts and zero paid - and `attempts` and `paymentsCount` are not columns on `payment_orders`; they come from the
provider, and `decideSweep` treats a failed read as `PROVIDER_ERROR`, never as zero. A row with an attempt is left at
`created` on purpose, so the oldest row in the banner is the one most likely to have had an attempt. Age cannot
support the claim, and the banner does not make a provider call per render, so every row is stated in the uncertain
register: "has not been confirmed yet", plus the support route if the reader was debited.

The same change removed a money promise. The copy used to end "if the first one also went through, a duplicate is
refundable, so the choice is yours". The published policy (`src/app/refund-policy/page.tsx`) refunds only "a duplicate
or failed-but-debited payment", defines a duplicate as "multiple debits for the same order due to a network glitch or
checkout timeout", and describes even that as reviewed and paid "within 5-7 business days" - so a second checkout paid
twice is not the case it names, and the case it names is a review rather than an entitlement. A payment screen may not
announce money the policy does not promise, so the sentence now offers the route instead: "if both went through,
contact support and we will sort it out". The pricing cell asserts the rendered notice contains no "refundable" and
the component source contains no "a duplicate is refundable", so the promise cannot come back quietly.

## What this does not do

- No new table, no migration, no RPC change.
- Test-mode rows are left alone (a live sweep sees `order_test_*` as "does not exist" and skips them; the banner
  filters by mode, so they never show in production).
- An order with a failed attempt stays `created` forever. That is deliberate, and it is why the banner copy had to
  stop claiming a check - and, since such a row is never retired by the sweep, why it also stopped claiming the
  checkout was never completed. Those rows still appear as `stale_created_order` in the reconciliation report, which is
  where a human should look at them.
- Nothing here reconciles settlement: a payment the provider has and our DB never recorded is still invisible to
  this sweep (see `docs/payment-reconciliation.md`).

## Auto-renew checkouts (30 Dec 2026)

An auto-renew checkout stores a Razorpay subscription id (`sub_`), so it is asked for at `/v1/subscriptions/{id}`. Its row
is retired only when the provider says the mandate is `expired` or `cancelled` and `paid_count` is 0. A mandate that is
still `created` can still be paid and stays (`MANDATE_STILL_PAYABLE`). The sweep never cancels a mandate.
