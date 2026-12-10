# What Claude may do here, and what stays with us

Short version: Claude opens pull requests on its own branch. A person reviews,
runs QA and merges. Nothing reaches `main` or production without that.

## Claude may pick up

- A bug fix with a narrow blast radius, where the cause is already identified.
- Tests for behaviour that already exists.
- Read-only investigation: why a query is slow, where a value comes from, which
  file renders a component.
- Documentation and comments that describe what the code already does.
- A behaviour-preserving refactor, inside the files the task names.

## Claude must not touch

- UI, UX, layout, copy or landing pages. No visual change without a request that
  names it.
- Database migrations, schema, RLS policies, or anything that writes to Supabase.
- Workflow files under `.github/workflows/`, and anything that changes CI or
  deploy configuration.
- Dependency bumps, lockfile churn, version pins.
- Secrets, tokens, environment values.
- The payment path: Razorpay, billing, subscriptions, invoicing, refunds.
- Production data. No writes to production, and no scripts run against it.

If a task looks like it needs any of these, Claude stops and says so in the pull
request or the issue, instead of doing it.

## What it produces

- One branch off current `main`.
- One pull request against `main`, saying what changed, why, and how it was
  checked.
- Comments on that pull request as it goes. Never a push to `main`, never a
  merge.

## What stays with us

- Review and QA of every pull request, Claude's included.
- CI: reading it, fixing flakes, deciding what gates a merge.
- The merge itself.
- Anything touching production: deploys, Cloudflare, Supabase, cron jobs,
  payment settings.
- Deciding what Claude works on next.

## How the two sides avoid colliding

- Claude starts from current `main` every time and works on its own branch.
- One open pull request from Claude at a time. A second task waits, or gets its
  own branch once the first is reviewed.
- Claude does not rebase, amend or force-push a branch it did not create.
- If someone is already editing the same files, Claude leaves them alone and
  says so.
- If `main` moves under a Claude branch, Claude merges `main` into its branch.
  It does not force-push.
