# Claude Code on GitHub Actions

`.github/workflows/claude.yml` runs [anthropics/claude-code-action](https://github.com/anthropics/claude-code-action)
so Claude Code can work on this repository from GitHub instead of someone
pasting prompts into a terminal.

## Two things a repo admin does once

1. Install the Claude GitHub App on `ORM-git/Carrier-hound`:
   <https://github.com/apps/claude>.
2. Add the secret `CLAUDE_CODE_OAUTH_TOKEN`. Generate it locally with
   `claude setup-token` while signed in to the Claude plan the runs should use,
   then paste it into Settings, Secrets and variables, Actions, as a new
   repository secret. It runs on that plan, so there is no separate Anthropic
   API bill.

If a run fails with an auth error, check that the secret exists and that the
App is installed on this repository, not only on the account.

## How a run starts

- **Dispatched, no UI needed.** Actions, Claude Code, Run workflow, with a
  prompt. The same thing over the API:
  `POST /repos/ORM-git/Carrier-hound/actions/workflows/claude.yml/dispatches`
  with `{"ref":"main","inputs":{"prompt":"..."}}`. Anyone who can dispatch a
  workflow needs write access to the repository.
- **A comment that mentions `@claude`**, on an issue, a pull request or a review
  comment. The action checks that the person commenting has write access before
  it does anything.

## What it may do

- Read the repository, push to a new branch, open and update pull requests, and
  comment.
- Read this pull request's CI results (`actions: read`).
- It does not merge. `main` is protected, and the job has no merge rights, so
  every change it makes arrives as a pull request for review.

## Limits worth knowing

- **Fork pull requests never run.** The action skips a pull request from a fork
  before it checks anything out, whoever opened it. `allow_fork_prs` stays
  `"false"`.
- **One run per pull request or issue.** A second trigger queues behind the
  first rather than pushing to the same branch underneath it.
- **A run is capped at 60 minutes** (`timeout-minutes`), so a stuck session
  cannot hold that concurrency slot indefinitely.
- **The other auth route** is a repository secret named `ANTHROPIC_API_KEY`,
  wired by swapping `claude_code_oauth_token:` for `anthropic_api_key:`. It
  bills a separate API account, which is why the OAuth token is the default
  here.

## Config drift

`.github/workflows/claude.yml` is pinned in
`scripts/config-drift-baseline.json`, so a later edit to it fails CI unless the
baseline is regenerated in the same change:

```
npx tsx scripts/check-config-drift.ts --update
```

See [config-drift.md](config-drift.md).
