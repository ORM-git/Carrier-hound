# Plan management: the app half, the detector half, and one DDL statement

A row appeared in `subscriptions` on 13 Dec with `plan_id = 'pro_comp'`, `provider = 'manual'`, `amount = 0` and
`metadata: {"note": "QA test account for a screen check"}`, on a user created four seconds earlier. It was a legitimate
QA fixture, but nobody could say who wrote it, because **`admin_audit_log` has no entry for it and its newest row of any
kind is 1 Dec**. No admin route writes `plan_id` or touches `subscriptions` at all, so nothing in the panel could have
produced it - and nothing in the panel could have recorded it either.

The lesson is not "the admin panel needs an audit". It is narrower and it matters more:

> Audit-first only covers writes that go through the application, and this one did not.

A grant UI with a perfect audit trail would not have caught this row. So plan management needs three things, and the
last one is the only one that catches a write which never touches our code.

## 1. The app half - plan management in the admin panel

- **A grantable-plan allowlist, not a free-text `plan_id`.** The field that let `pro_comp` exist is a field a UI must
  never accept from a form. The allowlist is the same set the constraint in §3 enforces, so the two cannot drift.
- **Audit before the write, and fail closed on the audit.** Same shape as `src/app/api/admin/flags/route.ts` and
  `src/app/api/admin/jobs/moderation/route.ts`: no audit row, no write, 503. A comp granted through a UI with no audit
  is worse than one granted by hand in the SQL editor, because it looks governed and is not.
- **A literal patch, not a variable.** `src/lib/admin/jobModeration.ts` writes two literal objects for this reason: the
  mass-assignment guard reads for it, and a literal makes the columns a route can touch visible at the call site.
- **A required reason and an expiry.** A comp with no end date is a permanent entitlement nobody revisits.
- **The source recorded as comp, not paid**, so an unearned entitlement never looks like revenue in the billing view.
- **Revocation with the same audit.** A grant path without a revoke path is half a feature.

## 2. The detector half - ours, and it does not need anyone's yes

A nightly check that flags **any active subscription with neither a payment nor a comp record naming an owner and a
reason**. That is the one that catches this class, because it does not care how the row was written. It belongs in the
same family as the ingest freshness checks: a count, a threshold, an alert, no UI.

## 3. The constraint - one statement, for the owner

The only thing here that catches a write which never touches our code. It is his to run; this document is the paste and
the reasoning, not an execution.

### The rule for the set

**The allowed set is the codes the application can write, union the values the table actually holds - never the data
alone.** A constraint written from `select distinct plan_id` is a constraint written from history, and history does not
contain the plan nobody has bought yet: the first person to buy it hits a check that rejects a legitimate purchase, and
nobody connects that outage back to the day the constraint was added. The app's own type is the authority for what it
can write; the table is the authority for what is already there. The set below is that union.

**What it enforces, from production on 13 Dec 2026** (counts in brackets):

| `plan_id` | rows |
|---|---|
| `domestic_monthly_199` | 7 |
| `weekly` | 5 |
| `monthly` | 4 |
| `pro_comp` | 4 |
| `intl_monthly_9` | 1 |

Plus **`quarterly`**, which has no rows yet and is in the set because of the rule above:
`src/lib/billing/autorenewPlans.ts` types the writable codes as `AutoRenewPlanCode = "weekly" | "monthly" | "quarterly"`,
so leaving it out would break the first quarterly purchase - which is exactly the breakage a constraint like this is
blamed for.

### The statement

```sql
alter table public.subscriptions
  add constraint subscriptions_plan_id_known
  check (plan_id in ('weekly', 'monthly', 'quarterly', 'intl_monthly_9', 'domestic_monthly_199', 'pro_comp'))
  not valid;
```

**`not valid` is deliberate and it is the important word.** The constraint applies to every new insert and update
immediately, but it does not re-check the rows already there, so it cannot fail on history and cannot be blocked by the
four `pro_comp` rows. Nothing is rewritten and no existing row is touched.

After the four `pro_comp` rows are reviewed (kept, or removed, or replaced with a comp that names an owner), this
statement promotes the constraint to cover history - a separate statement, run only when someone decides to:

```sql
alter table public.subscriptions validate constraint subscriptions_plan_id_known;
```

**Adding a plan later** means adding its code in the same breath as the app change that writes it, in one statement
that drops and re-adds the constraint. That is the intended friction: a new plan code becomes a deliberate act instead
of a string that appears in a table.

### What it does not do

It does not stop a comp. `pro_comp` is in the set on purpose, because comps are legitimate and the panel will grant
them. What it stops is a plan id that nobody chose - a typo, a stale script, a hand-written row from a model that
invented a name - becoming an active entitlement in silence.
