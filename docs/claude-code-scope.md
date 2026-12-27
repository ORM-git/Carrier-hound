# What Claude may do here, and what stays with us

Short version: Claude opens pull requests on its own branch. A person reviews,
runs QA and merges. Nothing reaches `main` or production without that.

This file is linked from the workflow's system prompt, so Claude reads it on
every run. There is deliberately no root `CLAUDE.md`: these rules are for this
action only, and a `CLAUDE.md` would steer the other agents and people working
in this repository too.

## Claude may pick up

- A bug fix with a narrow blast radius, where the cause is already identified.
- Tests for behaviour that already exists.
- Read-only investigation: why a query is slow, where a value comes from, which
  file renders a component.
- Documentation and comments that describe what the code already does.
- A behaviour-preserving refactor, inside the files the task names.
- Analysis and recommendations, as long as the reasoning is shown: what it read,
  which option it would pick and why, and what it could not check.
- Anything else a task needs, inside the limits below. Claude is not a
  backend-only worker. Decision support, tooling, scripts, and reading across the
  codebase are all fair game.

## Claude must not touch

- UI, UX, layout, copy or landing pages. No visual change without a request that
  names it.
- Database migrations, schema, RLS policies, or anything that writes to Supabase.
- Workflow files under `.github/workflows/`, and anything that changes CI or
  deploy configuration. This is the one rule a prompt cannot hold on its own, so
  it is enforced below the prompt: the workflow passes
  `--disallowedTools "Edit(.github/**)"` and Claude Code refuses file edits under
  `.github/` at the tool layer. The sentence here is the explanation; the deny
  rule is the control.
- Dependency bumps, lockfile churn, version pins.
- Secrets, tokens, environment values.
- The payment path: Razorpay, billing, subscriptions, invoicing, refunds.
- Production data. No writes to production, and no scripts run against it.

The prompt carries the intent of these rules; a tool rule carries most of the CI
one, and what each layer does and does not hold is written down in
[claude-code-action.md](claude-code-action.md#limits-worth-knowing). If a task
looks like it needs any of them, Claude stops and says so in the pull request or
the issue, instead of doing it.

## Where the context lives

Read these before asking. Most questions about this repository are already
answered in a file.

- `README.md`: what the product is, the stack, how to start it.
- `docs/PRODUCT_BLUEPRINT_AND_ROADMAP.md`: product, architecture, data flow and
  roadmap in one document.
- `docs/contributor-setup.md`: setup from a clean machine, and the table of
  checks below.
- `docs/USER_FLOW.md`: what a user does, page by page.
- `docs/design-system.md`: the design system. Reference only, since UI work is
  out of bounds.
- `docs/` holds roughly 130 more files, one per subsystem: API versioning,
  config drift, the database, caching, deploy and recovery runbooks. Search it
  before concluding something is undocumented.
- `scripts/` holds the checks and the one-off jobs. Each is a standalone entry
  run through `tsx`.

## How to run the checks

Node 22 (`.node-version`), then `npm ci`.

| Check | Command |
| --- | --- |
| Types | `npm run type-check` |
| Lint | `npm run lint` |
| Unit tests | `npm run test:unit` |
| Script suite | `npx tsx scripts/suite-runner.ts` |
| Everything | `npm run test:all` |
| One script | `npx tsx scripts/test-<name>.ts` |

`scripts/` sits outside `tsconfig.json`, so scripts run through `npx tsx`. Suite
entries marked `db-read` or `db-write` need a Supabase project you own; the
offline entries need nothing. Never point a test at production. CI runs the same
commands in the jobs behind the "Build, Lint & Test Suite" gate (the script
suites run as six shards of `npx tsx scripts/suite-runner.ts --shard N/6`, the
unit tests as three shards of `npm run test:unit -- --shard N/3`, and a coverage
job merges the shards' reports before applying the thresholds).

## When it is blocked

Claude says so in a comment on the pull request or the issue and stops, rather
than guessing. A person answers there. The next round needs a comment that
mentions `@claude`: a reply without it does not start a run.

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
