# Ingest cron backup (ingest.yml)

GitHub's `schedule:` trigger is best effort. Between 30 Nov and 3 Dec 2026 it fired `ingest.yml` only 4 times in about 3 days
instead of every 4 hours. From 5 Dec 2026 the owner wants an hourly run (a run takes about 45 minutes). Two backups keep the cadence near 1 hour without double runs.

## 1. In the workflow (this repo)
- `schedule` fires every hour (`17 * * * *`).
- A `guard` job skips a scheduled fire when another run of `ingest.yml` has Ingest Jobs running or succeeded within the last
  50 minutes. A run that only skipped does not count. Manual (`workflow_dispatch`) runs always go.
- The concurrency group `ingest-pipeline` is unchanged, so two runs never write at once.
- A skipped fire ends green with no ingest jobs and no cleanup.

## 2. Cloudflare Worker `workers/ingest-ts-trigger`
- Cron `7,37 * * * *`. Reads recent runs of `ingest.yml` on `main`; if nothing is queued or running and the newest real run is
  older than `STALE_MINUTES` (1440 = backstop only, since the nightly schedule in ingest.yml is primary; set in wrangler.toml, or override the variable in the Cloudflare dashboard without redeploying code), it calls `workflow_dispatch` once with `ref: main` and no inputs (same behaviour as the cron).
- No HTTP surface (404). Never retries a failed dispatch inside a tick. The token is never logged.

### What the owner must create (once)
1. GitHub: Settings > Developer settings > Fine-grained tokens > Generate. Resource owner: ORM-git. Repository access: only
   `Carrier-hound`. Permission: Actions = Read and write. Nothing else. Set an expiry (90 days) and a reminder to rotate.
2. Cloudflare: a Workers account. From `workers/ingest-ts-trigger`: `npx wrangler deploy`, then `npx wrangler secret put GITHUB_TOKEN`
   and paste the token in the terminal prompt (never in chat, never in a file).
3. Check: Cloudflare dashboard > Workers > carrier-hound-ingest-ts-trigger > Logs, look for `no dispatch: ...` or `dispatched ...` lines.
   Read-only check on GitHub: Actions > Scaled Job Ingestion & Cleanup Pipeline.
4. To switch it off: delete the worker or revoke the token. The workflow keeps working on its own.
