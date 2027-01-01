# CI-pinned artefacts

A pinned artefact is a committed file that a check compares against, or a config file whose sha256 is pinned in a
baseline. When one of them changes without its companion changing too, CI goes red for a reason nobody can read off
the diff. This page is the map: every pinned artefact, what it pins, which check reads it, and the exact command that
regenerates it.

Two failure modes this page exists to prevent:

- **A regenerated baseline that was never read.** Regenerating to get a branch green is the same as deleting the gate.
- **A baseline pinned to nothing.** `docs/baselines/score-drift-golden.json` held four all-zero distributions until
  21 Dec 2026: the check compared zeros with zeros, so a change to the scorer could not move it and nobody noticed.

## The rule

Any patch that changes a pinned artefact regenerates it in the same patch, against the `main` it will land on rather
than the tree it was built in, and the patch carries both halves of the diff so the reviewer sees what moved.

## Committed baselines and generated files

| Path | What it pins | Read by | Regenerate with | Where it runs |
| --- | --- | --- | --- | --- |
| `.eslint-baseline.json` | Per-file, per-rule ESLint warning counts; a branch pays for the warnings it adds | `scripts/run-lint.cjs` | `node scripts/lint-baseline.cjs`, on main, in its own commit, with the reason in the message | Lint gate |
| `budgets/performance.json` | Mobile Lighthouse budget (owner-measured baseline 82) | `scripts/check-perf-budget.mjs` | Hand-edited, owner-measured, never auto-written | CI Performance Budget (Lighthouse), non-blocking |
| `coverage-thresholds.json` | Coverage thresholds per area | `scripts/merge-coverage.ts` | Hand-edited | Coverage merge |
| `docs/baselines/score-drift-golden.json` | The scorer's distribution over the golden corpus, per profile | `scripts/score-distribution-check.ts`, asserted by `src/lib/eval/__tests__/scoreDistributionCheck.test.ts` | `npx tsx scripts/score-distribution-check.ts --write-golden-baseline` | Unit Tests (vitest) |
| `docs/baselines/score-drift-live.json` | The scorer's distribution over 2,000 live production jobs, captured 24 Dec 2026 (scoreVersion 17) - the "before" a scoring change is measured against, so drift is a comparison rather than a memory of a message | `scripts/score-distribution-check.ts` | `npx tsx scripts/score-distribution-check.ts --sample s.json --save-baseline docs/baselines/score-drift-live.json`, from a production sample, in its own commit, with the reason in the message | Script Test Suites |
| `scripts/config-drift-baseline.json` | sha256 of every deployment and CI config file listed below | `scripts/check-config-drift.ts` | `npx tsx scripts/check-config-drift.ts --update` | CI, config drift |
| `scripts/npm-scripts.baseline.json` | The npm script NAMES `package.json` is allowed to carry - names only, never commands, so a re-flagged or reformatted script is not a change here | `scripts/test-npm-script-names.ts` | Hand-edited: add the name in the same commit that adds the script, or remove it in the commit that deliberately retires one and say why in the message. There is no `--update` flag on purpose - regenerating this list to get a branch green is the same as deleting the gate | CI, Script Test Suites (shard 3/3) |
| `scripts/sql-function-grant-baseline.json` | Functions that existed before the grant rule and carry no revoke; anything not listed must revoke in the file that creates it | `scripts/test-sql-function-grant-policy.ts` | `npx tsx scripts/test-sql-function-grant-policy.ts --update` | CI, SQL function grant policy |
| `scripts/config/dead-targets-baseline.json` | Ingest targets known to be dead | `scripts/check-source-health.ts` | Hand-edited: remove the entry once the board is really alive | Source Health cron |
| `scripts/db-table-rls-baseline.json` | Public tables the schema dump reports with RLS off, each with the reason it is accepted; the check fails on any table not listed | `scripts/test-db-table-rls.ts` | Hand-edited: add a row with the reason, or turn RLS on in a migration | CI, Static, Type & Policy Checks |
| `scripts/sql-table-rls-baseline.json` | Tables that a migration creates without RLS, from the migration text rather than the dump | `scripts/test-sql-table-rls-policy.ts` | Hand-edited: add a row with the reason, or enable RLS in the creating migration | CI, Static, Type & Policy Checks |
| `scripts/typecheck-baseline.json` | Pre-existing `tsc` errors under `tsconfig.scripts.json`; the ratchet only shrinks | `scripts/typecheck-baseline.mjs --check` | `node scripts/typecheck-baseline.mjs --update` | CI |
| `security/audit-baseline.json` | Baselined high and critical npm advisories | `scripts/check-security-audit.cjs` | Hand-edited, with the advisory id and the reason it is accepted | `.github/workflows/security-scan.yml` |
| `supabase/schema.generated.sql` | The consolidated schema built from `supabase/migrations/` | `scripts/check-schema-dump-freshness.ts` | `npx tsx scripts/generate-schema-dump.ts` | CI, schema freshness |

## Config-drift covered files

These 39 files are hashed into `scripts/config-drift-baseline.json`. A change to any of them without `--update` in the
same patch fails the config drift step. The workflow rows are not a list anyone maintains: `coveredFiles()` scans
`.github/workflows/`, so a workflow added tomorrow is covered the moment it exists. `EXCLUDED_WORKFLOWS` in
`scripts/check-config-drift.ts` is the only way out, and each entry carries its reason.

| Path | Why it is covered |
| --- | --- |
| `netlify.toml` | Deploy configuration |
| `next.config.mjs` | Build output and headers |
| `package.json` | Build and test scripts |
| `.github/workflows/board-ingest.yml` | Scheduled ingest |
| `.github/workflows/capacity-report-cron.yml` | Scheduled capacity report |
| `.github/workflows/claude.yml` | Agent workflow |
| `.github/workflows/ci.yml` | The gate itself |
| `.github/workflows/daily-digest-cron.yml` | Scheduled digest |
| `.github/workflows/demo-warmup.yml` | Warms the demo after a production deploy; makes real requests to the live site |
| `.github/workflows/ingest.yml` | Ingest entry point |
| `.github/workflows/enrich-worker.yml` | Enrichment worker: the first scheduled job that spends money and writes model output, so its cadence is pinned twice (config drift here, and the cron fallback registry) |
| `.github/workflows/ingest-cleanup-cron.yml` | Ingest cleanup sweep |
| `.github/workflows/plan-regression.yml` | Plan regression |
| `.github/workflows/quality-advisory.yml` | Quality advisory |
| `.github/workflows/retention-cron.yml` | Retention sweep |
| `.github/workflows/check-resume-reparse-parity.yml` | Resume re-parse parity (dispatch-only, read-only): compares a stored profile's skills array to a fresh parse of the same document |
| `.github/workflows/security-scan.yml` | Security scan |
| `.github/workflows/backfill-scoring-inputs.yml` | Backfill scoring inputs |
| `.github/workflows/category-ai-dry-run.yml` | AI category dry run (manual, writes nothing) |
| `.github/workflows/category-backfill.yml` | Category backfill (manual, dry-run by default) |
| `.github/workflows/job-function-facets-refresh.yml` | Job-function facet snapshot refresh: rewrites the single cached row the job-functions route serves, so its schedule and its write are pinned |
| `.github/workflows/job-function-taxonomy-guard.yml` | The pull-request guard on the curated job-function vocabulary: it fails a PR that drops a function the live corpus carries, which is the moment a deny is introduced and the moment someone can fix it |
| `.github/workflows/company-industry-backfill.yml` | Company industry backfill (manual, dry-run by default) |
| `.github/workflows/company-logo-repair.yml` | Company Logo Repair (gated) |
| `.github/workflows/db-health-probe.yml` | Read-only DB Health Probe |
| `.github/workflows/db-reconciliation.yml` | Weekly Database Reconciliation Audit |
| `.github/workflows/deploy-ingest-ts-trigger.yml` | Deploy ingest-ts-trigger worker |
| `.github/workflows/deploy-ingest-watchdog.yml` | Deploys the ingest watchdog worker from main and reports what is live |
| `.github/workflows/description-backfill.yml` | Job description backfill |
| `.github/workflows/dunning-dispatch-cron.yml` | Dunning Outbox Dispatch Cron |
| `.github/workflows/enrich-jobs.yml` | AI job enrichment (manual, dry-run by default) |
| `.github/workflows/greenhouse-stripe-recovery.yml` | Stripe Greenhouse targeted recovery |
| `.github/workflows/inbound-poll-cron.yml` | Inbound Reply Poll |
| `.github/workflows/license-guard.yml` | OSS License Guard |
| `.github/workflows/oracle-descriptions-backfill.yml` | Oracle description backfill |
| `.github/workflows/oracle-thin-once.yml` | Oracle thin-description pass, dispatch-only and dry-only (no apply path, no cron) |
| `.github/workflows/postgrest-fixture-record.yml` | PostgREST fixture re-record (manual, reviewed as a diff) |
| `.github/workflows/python-ingest.yml` | Python Job Ingestion (every 6 hours) |
| `.github/workflows/radar-refresh-cron.yml` | Radar Aggregate Refresh |
| `.github/workflows/source-health-cron.yml` | Source Health Monitoring |
| `.github/workflows/work-auth-backfill.yml` | Work Authorization Backfill (manual) |
| `.github/workflows/workflow-failure-alert.yml` | Cron Failure Visibility Alert |
| `.github/workflows/dead-link-dry-run.yml` | Daily dead-link dry run (read only, writes nothing) |
| `.github/workflows/payments-pack-pr.yml` | Payments pack vitest and scripts/analysis pytest on pull requests (PR-scoped, offline, no secrets, no schedule) |
| `.github/workflows/scheduler-probe.yml` | Scheduler probe: a throwaway 21:41Z cron that echoes and writes a step summary, to tell a dead slot from a dead workflow (no checkout, no secrets, no writes) |
| `.github/workflows/deploy-drift.yml` | Deploy Drift Check: compares production's served commit to main's head every 15 minutes and fails past a 20-minute build window (read only, no secret) |
| `.github/workflows/review-gate-override.yml` | The gate's emergency path: a dispatch that pins the head and records the reason in the check summary, so a bypass is a readable artefact rather than an admin merge |
| `.github/workflows/review-gate.yml` | The merge rule as a check: reads the verdict comments and fails closed on a missing, stale, wrong-head or withdrawn verdict, so a merge cannot land without a GO at the head. While the script itself is not yet on the default branch - only the card that installs it - the run posts a neutral `review-gate` check saying so instead of failing for a reason it cannot pass |

Adding a workflow means adding it to the covered list in `scripts/check-config-drift.ts` and to this table in the same
patch, then regenerating the baseline.

## Registration surfaces

`scripts/suite-runner.ts` holds the `SUITES` list. A new test script under `scripts` is not run by anything until it has a line
there, and the runner cannot fail on a file it was never told about, so the line is the only thing that makes the test
real. Classify it `offline` unless it needs a service.

## The anti-rot check

`scripts/test-pinned-artifacts-doc.ts` keeps this page honest in both directions:

- every path this page names exists on disk;
- every pinned artefact in the tree, and every config-drift covered file, is named on this page.

It runs offline in the suite runner. When it fails, either a file moved and the page needs its row updated, or a new
pinned artefact landed without a row, in which case add the row with its regenerate command.

## What this check does not catch

It compares this page against the tree, and nothing more. It catches a pinned file that nobody documented, and a
documented path that has vanished. It cannot catch a baseline that was regenerated to accept a wrong value: that file
still exists, it is still named here, and the check is green. The score-drift case at the top of this page is the
example. That guard was green because every value was zero, and no inventory check would have said so. Only a check
that reads the values can catch that, and only once it has been shown to fail.
