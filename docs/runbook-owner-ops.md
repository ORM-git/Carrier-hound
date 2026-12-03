# Owner operations runbook (Pack 5 B3)

One ordered runbook for the repository owner, built only from what the repo states on base main
`acf6eb82d7796a6950e389cf1fe763e66af465d6` (3 Dec 2026) and from the PRs cited. Docs only: it changes no code,
workflow, schedule, secret or setting. Every step cites its source. Anything the repo cannot show is marked
**unknown, ask owner**. No secret value appears here; secret *names* are quoted from workflow files only.

---

## 1. How ingestion runs

Two writers share one lock, so they never write at the same time: both workflows use
`concurrency: group: ingest-pipeline` with `cancel-in-progress: false`
(`.github/workflows/ingest.yml`, `.github/workflows/python-ingest.yml`; `docs/ops/python-ingest-cohorts.md`).

| Workflow | Trigger (who) | What it does | Source |
|---|---|---|---|
| `Scaled Job Ingestion & Cleanup Pipeline` | GitHub cron `17 */4 * * *` (every 4 h, UTC) or manual dispatch by the owner | 5 shards (`matrix.shard` 0-4) run `npx tsx scripts/ingest.ts ... --skip-cleanup`, then one `cleanup` job runs `--cleanup-only` with the same cycle id. Dispatch inputs: `dry_run` (default false), `cap` (default 50000), `mode` (`scheduled` or `seed`), `source` (blank = all). | `.github/workflows/ingest.yml` |
| `Python Job Ingestion (every 4 hours)` | GitHub cron `47 2-23/4 * * *`, or manual dispatch by the owner | `plan` (watchdog gate) -> `ingest` per cohort (`non-workday`, `workday`) -> `aggregate`. Scheduled runs write, use production and may expire jobs. Manual runs default to `dry-run`; a manual write needs `mode=write-production-expire` **and** the confirm text `WRITE PRODUCTION AND EXPIRE`. Workday is partial coverage and never expires jobs. | `.github/workflows/python-ingest.yml`; `docs/runbooks.md` section 7 |
| `ATS Board Ingestion (Dry-Run / Manual Dispatch)` | manual dispatch only | Board-level run with `limit`, `ats`, `company` filters. | `.github/workflows/board-ingest.yml` |

Steps:
1. Do not dispatch from a feature branch; confirm the change you rely on is merged to the default branch first
   (`docs/ops/python-ingest-cohorts.md` step 1).
2. For a manual Python write, approve it as a separate owner action (`docs/ops/python-ingest-cohorts.md` step 2).
3. Required repository secrets, names only: `NEXT_PUBLIC_SUPABASE_URL` / `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` /
   `SUPABASE_SERVICE_KEY` (both workflows), plus `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` (Python). Without the Supabase pair
   the TypeScript ingester falls back to offline dry-run or fails with "Missing GitHub Repository Secrets"
   (`.github/workflows/ingest.yml`). Whether every secret is set: **unknown, ask owner**.
4. GitHub cron is best effort; a missed slot is not proof of a code failure (`docs/ops/python-ingest-cohorts.md`).
   A catch-up watchdog exists as code (`workers/ingest-watchdog`, cadence 240 min + 45 min grace), but activation is an
   owner step (wrangler secrets + deploy). Whether it is deployed: **unknown, ask owner**
   (`docs/ops/python-ingest-cohorts.md`, "Activation Procedure").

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

Also read as flags but **not in the registry** (read through `getRuntimeEnv`, which the registry guard does not scan):
`SHARED_RANKING_CACHE_ENABLED` and `TIER_CONTINUATION_ENABLED` (`src/app/api/jobs/recommended/route.ts`, lines ~499
and ~569; default off unless exactly `true`).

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
default is off when the variable is unset; the live host value is **unknown, ask owner**.

## 4. How to roll back a flag

1. Restore the previous value (or remove the variable, which means off for every registered flag) in the same host
   environment, then redeploy; public flags need a rebuild (`docs/feature-flags.md`; `src/lib/flags/flags.ts`
   `defaultEnabled: false`).
2. AI emergency: set `AI_GLOBAL_DISABLE=true` (server) and redeploy (`docs/feature-flags.md`).
3. Code rollback: `git revert` the offending merge and push to `main`; Cloudflare Pages auto-deploys `main`, so the
   revert commit is the whole deployment (`docs/hotfix-process.md` section 1).
4. Whether the owner uses the host dashboard's "roll back to previous deployment" instead: **unknown, ask owner**.
5. Record the incident in `docs/incident-log.md` (`docs/hotfix-process.md` section 3).

## 5. Merge queue and QA gates

1. There is **no GitHub merge queue** configured in the repo: no workflow has a `merge_group` trigger
   (`.github/workflows/*.yml`). Branch protection and required checks are not visible from the repo: **unknown, ask
   owner** (`docs/contributor-setup.md` section 6). The owner merges; agents push only their own branches.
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
   - Pending: `payments-pack-pr.yml` from #1088 (open) would run pytest on `scripts/analysis/` and the payments tests.
4. Never merge to main while red; fix forward on a branch (`docs/runbooks.md` section 5).
5. Known flake: `scripts/test-url-state-assertions.ts` (fix in open #1032). Rerun only the failed job.

## 6. picomatch audit exception (expires 2026-12-10)

1. `security/audit-baseline.json` carries `GHSA-fc5q-39xc-vjpf` (picomatch 4.0.7 via `@sentry/nextjs >
   @rollup/plugin-commonjs`), `reviewed_on` 2026-12-03, `expires_on` **2026-12-10**.
2. After that date `node scripts/check-security-audit.cjs` fails, so the `dependency-audit` job in
   `security-scan.yml` goes red on every PR to `main` from 11 Dec 05:30 IST and on the Mon 14 Dec scheduled run
   (#1084, `docs/audit-baseline-picomatch-rereview.md` on that branch).
3. Owner action by 9 Dec, per #1084: Path A (patched picomatch exists: refresh the lockfile, confirm
   `npm audit --omit=dev`, delete the entry) or Path B (still unpatched: a short re-review PR with live evidence and a
   new `expires_on`), merged before 10 Dec 23:59 UTC. Whether a patched release exists: **unknown, ask owner** (no live
   lookup was made here).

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

Owner SQL steps named in the repo (status of each on production: **unknown, ask owner**; a read-only
`select * from public.schema_migrations` answers it):

| Step | Source |
|---|---|
| Apply `20261112b_statement_timeouts.sql`, record it, run the post-apply verification query | `docs/statement-timeouts.md` "Manual Execution Flow (Owner)" |
| Apply `20261108a_pg_cron_scheduled_jobs.sql` (doc says NOT APPLIED); check `cron.timezone` first | `docs/pg-cron-schedules.md` |
| Read-only account-deletion preflight for `20261106h` before enabling deletion workflows | `docs/ops/account-deletion-preflight.md` |
| Read-only preflights before the autorenew and company-profile migrations | `supabase/scripts/preflight-autorenew-20261115a.sql`, `supabase/scripts/preflight-company-profile-20261122a.sql`, results log `supabase/scripts/preflight-live-results.md` |
| Rollback scripts for `20261116a` / `20261116b` | `supabase/scripts/rollback-20261116a.sql`, `rollback-20261116b-disable.sql`, `rollback-20261116b-remove-if-empty.sql` |
| DR reconciliation queries (read-only) | `docs/dr-runbook.md`, `supabase/scripts/reconciliation.sql` |
| Newest migrations on main, application status unknown | `supabase/migrations/20261202a_user_events.sql` to `20261202d_lockdown_backup_and_progress_tables.sql`, `20261203a_jobs_public_signed_in_salary.sql` |
| **Do not apply** | `supabase/scripts/apply-pending.sql` (header: "DO NOT APPLY / REVIEW PENDING - LOCAL DRAFT ONLY") |

## 8. Questions for the owner (listed, not answered)

1. Which migrations in `supabase/migrations/` are applied on production (`public.schema_migrations`)?
2. Is the `workers/ingest-watchdog` Cloudflare Worker deployed?
3. Are all ingestion secrets set (names in section 1)?
4. What branch protection and required checks are configured on `main`?
5. Live values of `NEXT_PUBLIC_BILLING_ENABLED` / `NEXT_PUBLIC_AUTORENEW_ENABLED` on Cloudflare Pages and Netlify, and
   which of `docs/feature-flags.md` ("defaults to true") or `src/lib/flags/flags.ts` (off) is meant?
6. Should `SHARED_RANKING_CACHE_ENABLED` and `TIER_CONTINUATION_ENABLED` be added to the flag registry?
7. Is host-dashboard deployment rollback part of the rollback procedure, or only `git revert`?
8. picomatch: Path A or Path B before 10 Dec?
