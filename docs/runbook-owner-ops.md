# Owner operations runbook (Pack 5 B3)

One ordered runbook for the repository owner, built only from what the repo states on base main
`acf6eb82d7796a6950e389cf1fe763e66af465d6` (3 Dec 2026) and from the PRs cited. Docs only: it changes no code,
workflow, schedule, secret or setting. Every step cites its source. Anything the repo cannot show is marked
**unknown, ask owner**. No secret value appears here; secret *names* are quoted from workflow files only.

**Update 5 Dec 2026:** owner answers to the section 8 questions are folded in below and marked "Owner answer". Facts that could be read from the repo or GitHub were checked against main `7315304330b20f2c0fa29b2a079299da8c57311b`.

---

## 0. A re-run does not pick up new main

When CI is red because of something that has already been fixed on `main`, **re-running the failed jobs does not help**.
GitHub replays the merge commit from the original run, so the re-run tests the same old `main` again and fails the same
way - which reads as "the fix did not work" when the fix was fine.

What to do instead: bring the branch up to date by **merging `main` into it** (never rebasing), which produces a new
head and a fresh run against current `main`. Then record, in the merge comment, that the PR's own diff is unchanged -
compare the set of added/removed lines before and after rather than the patch-id, because the patch-id moves whenever
main edited the same file nearby and the hunk context shifted.

## 1. How ingestion runs

**Two writers, two separate locks - they CAN overlap.** `ingest.yml` uses `concurrency: group: ingest-pipeline` and
`python-ingest.yml` uses `concurrency: group: python-ingest-pipeline`, both with `cancel-in-progress: false`. The second
group exists on purpose: it keeps the Python cohort from blocking the TypeScript fire, which is the whole reason it was
split out (`python-ingest.yml`'s own header says so). An earlier version of this page said the two share one lock and
therefore never write at the same time; that was wrong, and it is the sentence that decides whether someone starts a
second ingest while one is running. If the two should ever share one group, that is a workflow change in its own PR,
not a correction to this page.

| Workflow | Trigger (who) | What it does | Source |
|---|---|---|---|
| `Scaled Job Ingestion & Cleanup Pipeline` | GitHub cron `17 0-23/2 * * *` (every 2 h at :17, UTC) or manual dispatch by the owner | **One shard per fire, no matrix**: the run picks a single shard by rotating the run number through all twelve (`scripts/ingest-shard-rotation.mjs`), runs `npx tsx scripts/ingest.ts ... --skip-cleanup`, then one `cleanup` job runs `--cleanup-only` with the same cycle id. The twelve-shard and then four-shard matrices are gone: a shard is about 70 minutes at ~1,620 sources, so a full fire could not fit the 120-minute job timeout, and two concurrent shards took the database to 99% CPU against 0.07-0.15 of a core for one. Dispatch inputs: `dry_run` (default false), `cap` (default 50000), `mode` (`scheduled` or `seed`), `source` (blank = all). | `.github/workflows/ingest.yml` |
| `Python Job Ingestion (every 6 hours)` | GitHub cron `20 0-23/6 * * *` (every 6 h at :20, UTC), or manual dispatch by the owner | `plan` (watchdog gate) -> `ingest` per cohort (`non-workday`, `workday`) -> `aggregate`. Scheduled runs write, use production and may expire jobs. Manual runs default to `dry-run`; a manual write needs `mode=write-production-expire` **and** the confirm text `WRITE PRODUCTION AND EXPIRE`. Workday is partial coverage and never expires jobs. | `.github/workflows/python-ingest.yml`; `docs/runbooks.md` section 7 |
| `ATS Board Ingestion (Dry-Run / Manual Dispatch)` | manual dispatch only | Board-level run with `limit`, `ats`, `company` filters. | `.github/workflows/board-ingest.yml` |

Steps:
1. Do not dispatch from a feature branch; confirm the change you rely on is merged to the default branch first
   (`docs/ops/python-ingest-cohorts.md` step 1).
2. For a manual Python write, approve it as a separate owner action (`docs/ops/python-ingest-cohorts.md` step 2).
3. Required repository secrets, names only: `NEXT_PUBLIC_SUPABASE_URL` / `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` /
   `SUPABASE_SERVICE_KEY` (both workflows), plus `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` (Python). Without the Supabase pair
   the TypeScript ingester falls back to offline dry-run or fails with "Missing GitHub Repository Secrets"
   (`.github/workflows/ingest.yml`). Owner answer, names checked with `gh secret list` on 5 Dec: the Supabase
   secrets are set (`NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_SERVICE_KEY`), but
   **`ADZUNA_APP_ID` and `ADZUNA_APP_KEY` are missing**. The Adzuna source therefore returns 0 jobs while the run
   stays green. Adding them is an owner action (repo Settings > Secrets and variables > Actions).
4. GitHub cron is best effort; a missed slot is not proof of a code failure (`docs/ops/python-ingest-cohorts.md`).
5. **Design smell, not a bug, and not to be changed now:** the shard a board belongs to is its **position** in the
   enabled source list, partitioned by `idx % 12` after a stable ATS-first sort (`scripts/ingest.ts`). So any config
   insertion shifts every ATS board after the insertion point, and a board can change shard overnight with no code
   change. Nothing is skipped and the rotation still covers everything, but it makes "which shard is this board in"
   unstable, and a new wave lands spread across eleven shards, so the rotation alone can take most of a day before all
   of its boards are fetched once. If waves land often, sharding by a stable hash of the board id would keep a board
   in one shard forever; that is a workflow change and needs the owner's yes.
6. **A scheduled workflow whose only run in its history is a manual dispatch has never been proven to be scheduled.**
   The `on: schedule:` block proves nothing on its own: GitHub disables schedules on inactive repositories, a workflow
   can be disabled outright, and most of this repo's ingest fires arrive from the Cloudflare dispatcher rather than
   from GitHub's own cron. Check the `event` field on the runs, not the trigger block. On 12 Dec the daily cleanup had
   exactly one run in its history, a manual dispatch, while expiry depends entirely on it - so "it has a cron" was
   not an answer to whether expiry runs.
   A catch-up watchdog exists as code (`workers/ingest-watchdog`, cadence 240 min + 45 min grace), but activation is an
   owner step (wrangler secrets + deploy) (`docs/ops/python-ingest-cohorts.md`, "Activation Procedure").
   Owner answer: most likely **not deployed**. Check Cloudflare > Workers & Pages > `carrier-hound-ingest-watchdog`
   > Triggers; its secrets (`GITHUB_TOKEN`, `ALERT_WEBHOOK_URL`) are visible only in the Cloudflare dashboard.
   The GitHub schedules in `ingest.yml` and `python-ingest.yml` remain the live schedulers.

## 2. How to read ingest results

1. TypeScript run: download the `ingest-report-shard-<N>` artifacts (files `reports/ingest-report*.json` / `.md`,
   kept 14 days) (`.github/workflows/ingest.yml`, step "Upload Ingestion Report Artifact").
2. Python run: download `python-ingest-<cohort>-<run_id>` for each cohort; the `aggregate` job runs
   `python -m scripts.scraper.ingest_report aggregate`. The overall run is green only when every cohort is green; one red
   cohort means DEGRADED (`.github/workflows/python-ingest.yml`; `docs/runbooks.md` section 7).
3. In each report check selected/completed/failed sources, fetched and deduped totals, persistence-confirmed
   inserted/updated/unchanged counts, expiry outcome, guard reason, SHA and timestamps. A dry-run projection is not a
   confirmed write; fetched is not "new"; a zero net active delta can be legitimate
   (`docs/ops/python-ingest-cohorts.md` step 3).
4. Public cross-check: record `/api/stats` before and after, with the run SHA. Missing guest fields are unknown, not
   zero (`docs/ops/python-ingest-cohorts.md` step 4).
5. Green run but 0 inserts in `ingest_runs`: run `npx tsx scripts/board-verify-all.ts`, check secrets for rotation
   drift, mark confirmed dead sources in `SOURCES.md` (`docs/runbooks.md` section 6).

## 3. How a flag flip works

Flags are plain environment variables; there is no flag service, no per-user rollout and no change without a redeploy
(`docs/feature-flags.md`; `src/lib/flags/flags.ts` header).

Registered flags, verified in `src/lib/flags/flags.ts` `FLAGS` and each read at the cited call site:

| Variable | Rule | Scope | A call site |
|---|---|---|---|
| `NEXT_PUBLIC_BILLING_ENABLED` | exact `true` | public, build-time | `src/app/api/billing/razorpay/order/route.ts` |
| `NEXT_PUBLIC_AUTORENEW_ENABLED` | exact `true` | public, build-time | `src/app/api/billing/razorpay/subscription/route.ts` |
| `NEXT_PUBLIC_ONBOARDING_FLOW_ENABLED` | exact `true` | public, build-time | `src/config/onboarding.ts` |
| `NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED` | exact `true` | public, build-time | `src/config/onboarding.ts` |
| `ALLOW_LOCALHOST_CORS` | exact `true` | server | `netlify/functions/_cors.ts` |
| `AI_GLOBAL_DISABLE` | `true`/`1`/`yes`/`on` | server (kill switch) | `src/lib/ai/serviceHandler.ts` |
| `ENABLE_SERVER_TRACING` | exact `true` | server | `src/lib/monitoring/tracing.ts` |
| `__CAREERMONKE_LEGACY_CAP_FAIL_OPEN`, `__CAREERMONKE_LEGACY_DIGEST_SEND_EMPTY`, `__CAREERMONKE_LEGACY_EARLY_ACCESS` | exact `true` | server | `src/lib/early-access/gmail.ts` |
| `__CAREERMONKE_LEGACY_JOBS_SERVICE` | exact `true` | server | `src/lib/jobs/service.ts` |
| `__CAREERMONKE_LEGACY_RATE_LIMIT` | exact `true` | server | `src/app/api/jobs/recommended/route.ts` |

Also read as flags but **not in the registry** (read through `getRuntimeEnv`, which the registry guard
`scripts/test-flags-registry.ts` does not scan). Seven names, checked on main 7315304:

| Variable | Read in |
|---|---|
| `AI_STREAMING_ENABLED`, `AI_UPSTREAM_STREAMING_ENABLED` | `src/app/api/ai/stream/route.ts` |
| `SHARED_RANKING_CACHE_ENABLED`, `TIER_CONTINUATION_ENABLED`, `CONTINUATION_POOL_ENABLED` | `src/app/api/jobs/recommended/route.ts` |
| `CM_EXCLUDED_SKILLS_RPC`, `CM_PREFERRED_SKILLS_RANKING` | `src/app/api/jobs/capabilities/route.ts` |

Owner answer: add all seven to the registry and widen the registry test to cover `getRuntimeEnv` reads (follow-up PR; it touches `src/lib/flags/flags.ts` and `scripts/test-flags-registry.ts`).

Steps to flip:
1. Set (or remove) the variable in the host environment. Cloudflare Pages is primary, Netlify is the backup host
   (`docs/runbooks.md` section 4; `docs/feature-flags.md` "How to change a flag").
2. Redeploy. `NEXT_PUBLIC_` flags are inlined at build time and need a new build (`docs/feature-flags.md`).
3. Never put a secret value in a flag (`docs/feature-flags.md`).
4. Adding a new flag: entry in `FLAGS` (default off), keep the literal `process.env.NAME` form for public flags, then
   `npx tsx scripts/test-flags-registry.ts` (`docs/feature-flags.md` "Adding a flag").
5. Payment flags: the 7 payment questions from #1081 are awaiting the owner; this runbook does not recommend flipping
   either billing flag.

Note: `docs/feature-flags.md` says `NEXT_PUBLIC_BILLING_ENABLED` "Defaults to `true` for launch scope", while
`src/lib/flags/flags.ts` registers `defaultEnabled: false` ("Stays off until the owner activates billing"). The code
default is off when the variable is unset. Owner answer: intended live values are **billing ON, auto-renew OFF**
(prepaid Razorpay). Check them in Cloudflare Pages > carrier-hound > Settings > Variables and Secrets > Production;
both are build-time, so any change needs a redeploy.

## 4. How to roll back a flag

1. Restore the previous value (or remove the variable, which means off for every registered flag) in the same host
   environment, then redeploy; public flags need a rebuild (`docs/feature-flags.md`; `src/lib/flags/flags.ts`
   `defaultEnabled: false`).
2. AI emergency: set `AI_GLOBAL_DISABLE=true` (server) and redeploy (`docs/feature-flags.md`).
3. Code rollback: `git revert` the offending merge and push to `main`; Cloudflare Pages auto-deploys `main`, so the
   revert commit is the whole deployment (`docs/hotfix-process.md` section 1).
4. Owner answer: hotfix rollback is **`git revert` only**. The dashboard rollback in `docs/dr-runbook.md` is for
   Netlify, the backup host, and is stale.
5. Record the incident in `docs/incident-log.md` (`docs/hotfix-process.md` section 3).

## 5. Merge queue and QA gates

1. There is **no GitHub merge queue** configured in the repo: no workflow has a `merge_group` trigger
   (`.github/workflows/*.yml`). Branch protection, read with `gh api repos/ORM-git/Carrier-hound/branches/main/protection`
   on 5 Dec: `main` is protected; required checks are `Build, Lint & Test Suite`, `Dependency Audit Baseline` and
   `Secret Scanning (Gitleaks)`; required approvals 0. The owner merges; agents push only their own branches.
2. Merge order is stated per PR when PRs are stacked (example: #1087 is stacked on #1081, merge #1081 first, per the
   #1087 description). `CODEOWNERS` assigns `supabase/migrations/`, `netlify/functions/`, `src/app/api/` and
   `.github/workflows/` to `@ORM-git` (`.github/CODEOWNERS`).
3. Gates that run on a pull request:
   - `ci.yml` (every push and PR): one job "Build, Lint & Test Suite": Python `scripts/scraper/` pytest, error budget,
     type check, lint, build, Lighthouse performance budget, tail latency, sourcemap guard, bundle budget, sub-processor
     check, `npm run test:all` (`tsx scripts/suite-runner.ts && vitest run`), API and release versioning, schema dump
     freshness, config drift, suite-runner integrity (`.github/workflows/ci.yml`; `package.json`).
   - `security-scan.yml` (PRs to `main`, Mondays 04:00 UTC, dispatch): `dependency-audit`, `secret-scan`,
     `dependency-review`, `sbom` (`.github/workflows/security-scan.yml`).
   - `license-guard.yml` (PRs touching `package-lock.json`), `plan-regression.yml` (PRs touching
     `supabase/migrations/**`), `quality-advisory.yml` (non-blocking a11y/Lighthouse).
   - Gap: `ci.yml` runs `python -m pytest -q scripts/scraper/` only (line 52 on main 7315304), so Python tests under
     `scripts/analysis/` (for example from #1101 and #1105) do not run in CI. Owner answer: the fix is one line in
     `ci.yml` (owner-approved workflow change). `payments-pack-pr.yml` from #1088 would also cover it once merged.
4. Never merge to main while red; fix forward on a branch (`docs/runbooks.md` section 5).
5. Known local-only failures, not branch reds, and not worth chasing: `scripts/test-url-state-assertions.ts` needs a
   served page (puppeteer) and fails identically on a clean main checkout; `scripts/test-onboarding-persistence.ts`
   is killed with exit 137 (out of memory) on a small sandbox. Both show up in every local shard run. Judge them
   against the CI log, where they pass, rather than against a local run.
   Older known flake: `scripts/test-url-state-assertions.ts` (fix in open #1032). Rerun only the failed job.
6. **An assertion that can never fail is worse than no assertion, because it reads like coverage.** Five of these
   passed review in one day (12 Dec): a pricing attribute list that asserted a filtered array still contained every
   value, the `82 total files` cache-posture total that the file count could satisfy without the header counts being
   right, the header counts themselves once they were pinned to a literal, the `countryClauseScan` allowlist entry
   that named a file the scan never reached, and a `cardFacts().some((f) => f === "")` check on an array the helper
   had already filtered. None of them could go red.
   - When you add a guard, break the thing it guards and watch it fail. If it stays green, it guards nothing.
   - Be suspicious of assertions over a collection that was filtered, mapped or defaulted on the way in, and of
     exact totals that one of several counts can satisfy.
   - A guard on a scan is only proven when the scan has been shown to reach a file that does break it.
8. **A "tsc clean" claim about `scripts/` means `npm run typecheck:scripts`, not `tsc --noEmit`.** The root
   `tsconfig.json` excludes `scripts/`, so the plain command exits 0 without reading any of the ingest, scraper or
   bookkeeping code: it is true and it says nothing about the change. The wider config (`tsconfig.scripts.json`)
   needs a 6 GB heap - with the default it dies in a scavenge OOM, and an OOM reads like silence. On 12 Dec two
   heads were reported "tsc clean" that had never been type-checked at all, and the wider check finds 258 errors in
   119 files on main.
9. **Pin the call site, not only the unit.** A helper can be correct, tested and unused. On 12 Dec the All Filters
   drawer's own test passed while `src/app/jobs/page.tsx` passed it nothing - the prop was never wired - and the defect
   stayed exactly where it was through a green suite and a green CI run. A test that renders the real page and asserts
   the rendered outcome (the chip reads "Country: IN", Confirm writes that country into the URL) is what closes that
   gap, and the proof is deletion: remove the wiring line and watch the case fail.

## 6. picomatch audit exception (resolved)

Resolved on 4 Dec 2026: #1160 (merged) removed the `GHSA-fc5q-39xc-vjpf` entry from
`security/audit-baseline.json` because the advisory was withdrawn. The 10 Dec expiry no longer applies; neither path A
nor path B from #1084 is needed, and #1084 is superseded (owner can close it).

## 7. Owner-only SQL steps

A PR never applies SQL. Migrations are applied by the owner in the Supabase SQL Editor and then recorded
(`docs/contributor-setup.md` section 5; `docs/zero-downtime-migrations.md` "Apply and record").

General flow:
1. Read the migration's execution mode first; a concurrent-index migration must run alone in an autocommit session,
   never in a transaction batch (`docs/zero-downtime-migrations.md`).
2. Apply it in the Supabase SQL Editor.
3. Record it: `node scripts/record-migration.cjs <file>` (writes `public.schema_migrations`; `--dry-run` supported)
   (`scripts/record-migration.cjs`). It reads credentials from the owner's local `.env.local` / `.env`; never paste them
   anywhere.
4. Every migration has a commented `ROLLBACK` section (`scripts/test-migration-rollback-policy.ts`); general recovery:
   `supabase/scripts/rollback-notes.md`. Bad apply: write a new corrective migration, never edit an applied one
   (`docs/hotfix-process.md` section 2).

Owner answer (5 Dec): only the owner can see which migrations are applied. Main 7315304 has 108 files in
`supabase/migrations/` (last `20261204c_payment_orders_offer_link.sql`). The 9 staged files under
`docs/proposed/executable/` are **not applied** (one is marked `NEEDS_OWNER_DECISION`). To compare, run the read-only
`select * from public.schema_migrations` in the Supabase SQL Editor and diff it against the repo list.

Owner SQL steps named in the repo:

| Step | Source |
|---|---|
| Apply `20261112b_statement_timeouts.sql`, record it, run the post-apply verification query | `docs/statement-timeouts.md` "Manual Execution Flow (Owner)" |
| Apply `20261108a_pg_cron_scheduled_jobs.sql` (doc says NOT APPLIED); check `cron.timezone` first | `docs/pg-cron-schedules.md` |
| Read-only account-deletion preflight for `20261106h` before enabling deletion workflows | `docs/ops/account-deletion-preflight.md` |
| Read-only preflights before the autorenew and company-profile migrations | `supabase/scripts/preflight-autorenew-20261115a.sql`, `supabase/scripts/preflight-company-profile-20261122a.sql`, results log `supabase/scripts/preflight-live-results.md` |
| Rollback scripts for `20261116a` / `20261116b` | `supabase/scripts/rollback-20261116a.sql`, `rollback-20261116b-disable.sql`, `rollback-20261116b-remove-if-empty.sql` |
| DR reconciliation queries (read-only) | `docs/dr-runbook.md`, `supabase/scripts/reconciliation.sql` |
| Newest migrations on main, application status unknown | through `supabase/migrations/20261204c_payment_orders_offer_link.sql` |
| **Do not apply** | `supabase/scripts/apply-pending.sql` (header: "DO NOT APPLY / REVIEW PENDING - LOCAL DRAFT ONLY") |

## 8. Owner answers (5 Dec 2026)

| # | Question | Answer | Checked here |
|---|---|---|---|
| 1 | Applied migrations on prod | Owner only; 9 staged files in `docs/proposed/executable/` not applied | file counts on main |
| 2 | Watchdog worker deployed? | Most likely not; check the Cloudflare dashboard | no (dashboard only) |
| 3 | Ingestion secrets set? | Yes, except `ADZUNA_APP_ID` / `ADZUNA_APP_KEY` (missing) | names via `gh secret list` |
| 4 | Branch protection | Protected; 3 required checks; 0 approvals | `gh api` (owner said 1 check; API shows 3) |
| 5 | Billing flags | Billing ON, auto-renew OFF intended; code default both off | no (dashboard only) |
| 6 | Register runtime flags? | Yes, all 7; widen the registry test | names via `git grep` |
| 7 | Dashboard rollback? | No: `git revert` only; DR-runbook dashboard rollback is stale (Netlify) | no |
| 8 | picomatch | Resolved by #1160; #1084 superseded | #1160 merged 4 Dec |
| 9 | `scripts/analysis/` tests in CI | Real gap; one-line `ci.yml` fix | `ci.yml` line 52 |

Open owner actions: add the two Adzuna secrets; confirm the watchdog decision; approve the `ci.yml` one-line change and
the flag-registry follow-up; close #1084.
