# carrier-hound-ingest-ts-trigger

The Cloudflare worker that is the **real clock** for this repo's scheduled workflows.

GitHub's `schedule:` trigger delivers late and irregularly rather than never: on 1 Jan 2027 two of this repo's scheduled runs arrived 80 and 93 minutes after the fires they answer, which is why a cron here is a declaration and not a clock. (This paragraph used to say the trigger had stopped delivering for every workflow on 11 Dec 2026, which is false.) This worker ticks every 30 minutes (`[triggers] crons` in `wrangler.toml`) and dispatches each workflow in `FALLBACK_WORKFLOWS` that is enabled, idle, and past its own `cadenceMinutes + slackMinutes`. A workflow's cron expression in `.github/workflows/` is a declaration; **this file is what actually fires it.**

## Deploying

Deploys run from `.github/workflows/deploy-ingest-ts-trigger.yml` on any push to `main` under `workers/ingest-ts-trigger/**`, and by manual dispatch.

It needs two **repository** Actions secrets on `ORM-git/Carrier-hound` (repository level - not organisation, not environment, because the workflow has no `environment:` key):

| Secret | What it is |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | API token with **Workers Scripts: Edit** on the account that owns `carrier-hound-ingest-ts-trigger` |
| `CLOUDFLARE_ACCOUNT_ID` | That account's id |

If either is missing, the deploy job **skips with a notice naming the missing secret** rather than failing red: a missing secret is a setup gap, not a broken build, and a red board for it trains people to ignore red.

To deploy by hand instead:

```bash
cd workers/ingest-ts-trigger
npx wrangler@3 deploy \
  --var WORKER_COMMIT:"$(git rev-parse HEAD)" \
  --var WORKER_BUILT_AT:"$(date -u +%Y-%m-%dT%H:%M:%SZ)"
```

The GitHub token the worker dispatches with is a worker secret, not a repository secret:

```bash
npx wrangler@3 secret put GITHUB_TOKEN
```

Fine-grained personal access token, repository access **only** `ORM-git/Carrier-hound`, permission **Actions: Read and write** (nothing else).

## Asking what is running

```bash
curl -s https://carrier-hound-ingest-ts-trigger.<account>.workers.dev/version
# {"worker":"carrier-hound-ingest-ts-trigger","commit":"<sha>","builtAt":"<iso>"}
```

`commit` and `builtAt` come from the `--var` values above. `"unknown"` means the deployed build was pushed by hand without them.

That endpoint exists because of a real failure: a merge changed the registry here from `radar-refresh` at 180/45 minutes to 30/30, and because nothing deployed the worker, the running build kept the old numbers while the repo said otherwise. The only way to tell was to infer it from dispatch timings. Now it can be asked.

## The registry

`FALLBACK_WORKFLOWS` in `src/index.ts` carries one entry per workflow: its file, its cadence, its slack, and whether a run counts as real. Invariants enforced by the tests:

- slack is never more than half a cadence, so a backstop cannot fall a whole cadence behind;
- every workflow with a `schedule:` trigger is either covered by the registry or named as deliberately left alone;
- a workflow's declared cron interval equals the registry's `cadenceMinutes` (see `test/radar-refresh-trigger.test.ts`), so the two cannot drift apart again.

## Tests

```bash
npx vitest run workers/ingest-ts-trigger/test
```
