# Runbooks: Recurring Operational Failures

## 1. A scheduled cron fails with `missing_env`

Symptom: Actions run log ends with `Reason: missing_env`.

1. Open the failing script's env list in its workflow file
   (`.github/workflows/*cron*.yml`) - every `secrets.X` referenced must
   exist under repo Settings > Secrets and variables > Actions.
2. Add the missing secret, re-run with `workflow_dispatch`
   (dry_run=false), and confirm `Status: SUCCESS` with a real send.

## 2. Groq quota / key failures in AI routes or matching cron

Symptom: AI routes fall back to rules-based content; Sentry shows Groq
401/429.

1. Check key validity and spend at console.groq.com.
2. If rotating, follow `docs/security/secrets-rotation-runbook.md` and
   update GitHub Actions + Cloudflare + Netlify env together.
3. The circuit breaker (PR #239) opens after repeated timeouts - it
   recovers on its own; no deploy needed.

## 3. GitHub Actions minutes / billing exhausted

Symptom: workflows stop queueing; billing banner on the repo.

1. Public repos get free Actions minutes - the repo is public since
   2026-11-05, which is the current workaround.
2. Owner to clear the failed payment / spending limit in org billing if
   the repo ever goes private again.

## 4. Netlify backup deploys paused

Symptom: Netlify deploys fail with credits exhausted.

1. Cloudflare Pages (carrier-hound.pages.dev) is primary; Netlify is a
   backup host. No action needed for users.
2. Credits reset monthly; pause Netlify builds until then.

See also: [dns-cutover-runbook.md](dns-cutover-runbook.md) for the untested plan to move the domain between hosts.

## 5. Main CI red after a workflow change

Symptom: security-scan or ci workflow fails on `main`.

1. Read the failing job log; the usual cause is a missing
   `permissions:` block (needs `contents: read`, `checks: write` for
   review jobs) - see PR #242.
2. Fix forward on a branch; never merge to main while red.

## 6. Ingestion produces zero new jobs

Symptom: ingest workflow green but `ingest_runs` shows 0 inserts.

1. Run `npx tsx scripts/board-verify-all.ts` to find dead sources.
2. Check Groq/Supabase secrets are still valid (rotation drift).
3. Dead sources stay listed in SOURCES.md - mark them dead there when
   confirmed.

## 7. Python ingestion cohorts: owner verification (not run by agents)

Symptom: Python ingestion workflow failure or degraded cohort status reported in Actions.

`python-ingest.yml` runs two independent cohorts, `non-workday` then `workday`, each with its own report
(`python-ingest-<cohort>-<run_id>` artifact) and its own failed-source write guard. The overall job is green
only when every cohort is green: one red cohort means DEGRADED, not success. Workday is partial coverage and
never expires jobs. Scheduled runs keep the old authority (write, production, expire); manual runs default to
`dry-run`, and a manual write needs `mode=write-production-expire` plus the confirm text
`WRITE PRODUCTION AND EXPIRE`.

Owner sequence, each step separately approved:

1. Review the exact PR head SHA and its CI (pytest `scripts/scraper/`, including `test_cohorts.py` and the #703
   Workday deadline/backoff tests).
2. Merge (separate approval). GitHub cron only runs from the default branch and is best-effort: confirm the
   workflow is active in Actions, and do not treat a missing scheduled run as proof the code failed.
3. Optional: manual `dry-run` with `cohort=both`. Check each cohort report: selected / completed / failed
   sources, fetched vs unique, projected counts. Dry runs never write; projections are not confirmed writes.
4. Before any write run, record a timestamped "before" reading from the CM site with the established CM test
   account (or the public `/api/stats`). Anonymous `/api/stats` only returns `jobsToday` and `updatedAt`:
   a field that is absent is unknown, never zero. Never use a service-role key or a user's session token in a
   public checker, and never read the production DB directly for this.
5. Write run (scheduled, or manual with the confirm text). For each cohort record: SHA, start/finish, failed
   sources, `guard` reason, confirmed inserted / updated / unchanged / expired, persistence failures.
6. Record a timestamped "after" reading the same way as step 4. Fetched jobs are not new jobs, and a zero net
   active delta can be real: never force writes to move a number.
7. If one cohort keeps failing (for example Workday 429 on the runner IP), the other cohort still writes;
   escalate the failing one through the owner checklist instead of loosening the guard or retrying faster.

## 8. A lane needs a preview deployment and its URL 404s

Symptom: a preview deployment for your branch sits at `queued / idle`, and both
`<hash>.carrier-hound.pages.dev` and `<branch>.carrier-hound.pages.dev` return 404.

Cause: `source.config.preview_deployment_setting` is the only field on the project that gates previews, and
it is set to `custom` - the API's values are `all`, `custom`, `none`. `custom` means "build previews only
for the branches in `source.config.preview_branch_includes`". Previews are otherwise enabled:
`deployments_enabled` is true and the preview environment is configured (`deployment_configs.preview`). The
include list is kept short on purpose: every listed branch builds on every push, the account builds one
deployment at a time, and a long list starves production builds (10 Dec: 37 deploys in 44 minutes,
production starved).

A skipped deployment never enters the build queue, so nothing is "stuck behind" one and no concurrency
setting is involved: the record carries `is_skipped: true` with `skip_reason: "branch_config"`, every stage
is `idle` with `started_on: null`, and no alias is created. In the deployments list, `idle` means skipped
and `active` means genuinely queued or running - read `skip_reason`, not the stage name.

1. Push your branch. Cloudflare creates a deployment row for every push even when the branch is not listed;
   it sits idle and its URL 404s.
2. Retry that deployment. A retry builds the branch even when it is not in the include list:
   `POST https://api.cloudflare.com/client/v4/accounts/<account_id>/pages/projects/carrier-hound/deployments/<deployment_id>/retry`
   with `Authorization: Bearer <Cloudflare Pages API token from the vault>`. Find `<deployment_id>` with
   `GET .../pages/projects/carrier-hound/deployments?per_page=25` and match `deployment_trigger.metadata.branch`.
3. Expect a wait before it starts: the retried row can sit idle for about five minutes while the single build
   slot is busy. Build takes 4-10 minutes, then deploy. The preview environment carries `nodejs_compat`, so
   next-on-pages works.
4. Use the hash URL from the deployment record (`<hash>.carrier-hound.pages.dev`). The branch alias is
   published too, but it is not always the full branch name: `row463-unknown-job-function-category` was
   aliased as `row463-unknown-job-function.carrier-hound.pages.dev`, while `cm/post-onboarding-demo` kept its
   full name. Read the deployment's `aliases` field instead of building the hostname yourself, and do not read
   a 404 on a guessed alias as a failed build.
5. Do not edit the include list to unblock one branch. Ask for a branch to be added only when it pushes
   repeatedly; one-off previews go through the retry in step 2.
