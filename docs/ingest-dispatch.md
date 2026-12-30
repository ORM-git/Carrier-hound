# Who dispatches what: the three workers, and the one question we cannot settle

The repository holds three Cloudflare workers that can start a workflow. They were written at different times, by different changes, and until 20 Dec 2026 nothing in one place said which of them is live or what each actually fires. This is that place.

| Worker | Tick | What it can start | Deploy path |
| --- | --- | --- | --- |
| `carrier-hound-ingest-ts-trigger` | `7,37 * * * *` | `ingest.yml` (cadence 120 + 30 slack), `python-ingest.yml` (360 + 60), `source-health-cron.yml` (1440 + 120), and seven others in `FALLBACK_WORKFLOWS` | **Automatic**: `.github/workflows/deploy-ingest-ts-trigger.yml`, last successful runs 13 Dec 03:26Z and 13:02Z |
| `carrier-hound-ingest-dispatcher` | `0,17,30,47 * * * *` | `ingest.yml` light fires at :17, `python-ingest.yml` at :20, `source-health-cron.yml` at 04:30 | **None in the repo.** Hand-deployed at some point; `wrangler deploy` is the only route |
| `carrier-hound-ingest-watchdog` | `*/15 * * * *` | `python-ingest.yml` when its cohort is overdue, `source-health-cron.yml` as a heartbeat | **None in the repo** |

`carrier-hound-ingest-ts-trigger` describes itself as "the real clock for this repo's scheduled workflows", and its README is explicit that a cron expression in `.github/workflows/` is a declaration while the worker is what fires it.

## What the run list says

Last 14 `ingest.yml` runs, `created_at` in UTC:

```
04:54:03 schedule          22:59:27 schedule
03:17:53 workflow_dispatch 21:07:37 workflow_dispatch
01:17:53 workflow_dispatch 18:22:33 schedule
                           17:07:37 workflow_dispatch
                           14:06:29 schedule
                           13:17:53 workflow_dispatch
                           11:07:37 workflow_dispatch
                           07:50:54 schedule
                           07:17:53 workflow_dispatch
                           05:17:53 workflow_dispatch
                           03:17:53 workflow_dispatch
```

`:07:37` is the ts-trigger's `:07` tick plus ~37 seconds. `:17:53` is the dispatcher's `:17` tick plus ~53 seconds. The `schedule` runs are GitHub's own delivery, late and irregular.

## The deployed dispatcher did not match its own config - answered 30 Dec 2026

Two sources disagreed about the same worker:

- **`workers/ingest-dispatcher/wrangler.toml` in the tree** set `LIGHT_FIRES_ENABLED = "false"`, and its own comment
  said light fires stay off "until ingest.yml's guard reads the fire input". `decideFire` honours it: a light fire with
  the flag off returns a skip.
- **The run list** showed `ingest.yml` dispatched at `:17:53` repeatedly, which is that worker's tick and no other
  candidate in the repo.

**Settled:** `ingest.yml` #426 was created at `08:17:53Z` on 30 Dec with `event=workflow_dispatch` and **actor
`ORM-git`**, which is the worker's own PAT. Every `ingest.yml` fire is `profile: "light"`, and `decideFire` refuses a
light fire when the flag is off. So **the deployed value is `true` and the file was stale.** The file now says `true`,
with the reason beside it, so a redeploy describes the worker we want rather than the one we once had.

**What that cost, and what fixed the visibility:** the worker returned silently on a tick that matched no declared fire,
so "the worker ticked at `:30` and found nothing due" could not be seen anywhere. That is how the source-health `04:30Z`
and `12:30Z` slots went dark for 17 hours with no run, no error and no record. Every tick now writes one row to
`cron_run_logs` (`job_type = 'ingest_dispatcher_tick'`) naming the minute, the fires that were due and what the worker
did with each, including the ticks that matched nothing.

**Still open, and it is a Cloudflare read:** the deployed trigger list. The file declares
`crons = ["17,20,30 * * * *"]` and the worker dispatches at `:17`, but nothing has dispatched at `:30`, so either the
deployed trigger list lacks `30` or the deployed `DECLARED_FIRES` predates the source-health entries. `npx wrangler
deployments list` for `carrier-hound-ingest-dispatcher` settles it, and **the file only takes effect on redeploy** -
which is exactly how the flag drifted in the first place. Do not redeploy to find out: reconcile first, then deploy.

## What this is not

Not a fix. `wrangler.toml` in the tree is not the running worker: a change here reaches Cloudflare only on a redeploy, and nothing in this repository's automation deploys either of these two workers. Anything merged against them is a fix to the repository, not to the behaviour, and should say so in its own body.
