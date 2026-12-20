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

## The open question: the deployed dispatcher does not match its own config

Two sources disagree about the same worker:

- **`workers/ingest-dispatcher/wrangler.toml` in the tree** sets `LIGHT_FIRES_ENABLED = "false"`, and its own comment says light fires stay off "until ingest.yml's guard reads the fire input". `decideFire` honours it: a light fire with the flag off returns a skip.
- **The run list** shows `ingest.yml` dispatched at `:17:53` repeatedly, which is that worker's tick and no other candidate in the repo.

So either the deployed worker was built before the flag existed, or its deployed variables were set by hand to something the file does not say. **We cannot tell from inside the repository, and no agent here may sign in to Cloudflare to look.**

What would settle it, in order of cheapness:

1. `npx wrangler deployments list` for `carrier-hound-ingest-dispatcher`, then `wrangler deployments view <id>` to read the vars that build carried. One command, no sign-in beyond the token already used to deploy.
2. The worker's own per-fire record: it writes one line per due fire to `error_events` (route `cron-dispatcher`) or to `DISPATCH_WEBHOOK_URL`. That table held five rows on 20 Dec, all `/api/radar`, so either those secrets are unset or the worker is not the caller.
3. Deploying the current tree and watching whether `:17:53` dispatches stop. Conclusive, but it changes behaviour to answer a question.

## What this is not

Not a fix. `wrangler.toml` in the tree is not the running worker: a change here reaches Cloudflare only on a redeploy, and nothing in this repository's automation deploys either of these two workers. Anything merged against them is a fix to the repository, not to the behaviour, and should say so in its own body.
