# Claude Code on GitHub Actions

`.github/workflows/claude.yml` runs [anthropics/claude-code-action](https://github.com/anthropics/claude-code-action)
so Claude Code can work on this repository from GitHub instead of someone
pasting prompts into a terminal.

What Claude may pick up, what it must leave alone, and how its work and ours
stay apart: [claude-code-scope.md](claude-code-scope.md). Read that before
asking it for anything.

## The one thing to set up: a repository secret

1. On your own computer, install Claude Code once:
   `npm install -g @anthropic-ai/claude-code`.
2. Run `claude setup-token`. It opens a browser, you sign in to the Claude plan
   the runs should use, and when it finishes it prints a long token. Copy it.
3. In this repository: Settings, Secrets and variables, Actions, then
   New repository secret.
4. Name it exactly `CLAUDE_CODE_OAUTH_TOKEN`. Paste the token as the value.
   Add secret.

Adding a repository secret needs admin access to the repository.

That token runs on the Claude plan you already pay for, so there is no separate
Anthropic API bill. `ANTHROPIC_API_KEY` is the alternative: create that secret
instead and swap `claude_code_oauth_token:` for `anthropic_api_key:` in the
workflow, which bills a separate API account.

Until the secret exists the workflow is present and every run fails at the auth
step. That is expected, not a defect.

## Why there is no Claude GitHub App

The action can work two ways: through the Claude GitHub App, or through a plain
GitHub token. This repository uses the token, `github_token: ${{ secrets.GITHUB_TOKEN }}`,
for two reasons:

- The app installs on the account that owns the repository. That account here is
  a personal account belonging to someone else, so installing it needs that
  person, not a collaborator.
- The app's permission set is fixed and much wider than this job needs: read on
  administration and Dependabot alerts, read and write on repository creation,
  repository hooks and workflows. That is not a trade worth making for a
  convenience on our side.

Two consequences, both expected:

- Comments from Claude appear as `github-actions` rather than `claude[bot]`.
- Sticky comments do not work, so a run leaves separate comments rather than
  updating one.

## How a run starts

- **Dispatched, no UI needed.** Actions, Claude Code, Run workflow, with a
  prompt. The same thing over the API:
  `POST /repos/ORM-git/Carrier-hound/actions/workflows/claude.yml/dispatches`
  with `{"ref":"main","inputs":{"prompt":"..."}}`. Dispatching a workflow needs
  write access to the repository.
- **A comment that mentions `@claude`**, on an issue, a pull request or a review
  comment, from an owner, a member or a collaborator. The job's own `if:` checks
  `author_association` first, so a comment from anyone else never starts a run;
  the action repeats the write-access check before it does anything.

## What it may do

- Read the repository, push to a new branch, open and update pull requests, and
  comment.
- Read this pull request's CI results (`actions: read`).
- Merge, if it chose to. `contents: write` is exactly what the merge endpoint
  needs and the action can run commands, so the token carries the ability. What
  stops a merge is `main`'s branch protection, not the workflow: that is why the
  protection matters and should stay on. Nothing lands without review.

## Limits worth knowing

- **Fork pull requests never run.** The action skips a pull request from a fork
  before it checks anything out, whoever opened it. `allow_fork_prs` stays
  `"false"`.
- **One run per pull request or issue.** A second trigger queues behind the
  first rather than pushing to the same branch underneath it.
- **A run is capped at 60 minutes** (`timeout-minutes`), so a stuck session
  cannot hold that concurrency slot indefinitely.
- **The action is pinned to a commit** (`d305b0f`, v1.0.296), not the `v1` tag.
  This job holds a write token and the long-lived OAuth token, so a retag must not
  silently change the code that receives them. Bumping it is a deliberate edit
  that regenerates the config-drift baseline in the same change.
- **Three layers, and what each one actually holds.**
  - The system prompt is an instruction to a model. It explains the rules, and a
    steered run can argue around it, so nothing here rests on it.
  - The deny rules in `claude_args` are enforcement for file writes. Claude Code
    refuses edits under `.github/` at the tool layer: its file tools, and the file
    commands it recognises inside Bash (`>` redirects, `tee`, `sed`). An arbitrary
    program run through Bash is not covered by a rule.
  - The tool list holds the operations the action can perform. It exposes file
    operations (commit, push to a branch, open and update a pull request),
    comments and CI reads. There is no merge tool to call.
- **Merge.** `Bash(gh pr merge:*)` is denied too, which stops the documented
  command and not every route: a rule matches command text, and Bash can run any
  program, so `gh api` or a script calling the merge endpoint is not covered. What
  holds is `main`'s branch protection, which requires review.
- **A push to `main` cannot be denied by a rule.** The action pushes branches
  through its own file-operations tool, and the action's security doc records that
  a `git push` deny rule also covers those wrapper scripts, so denying it would
  stop the action pushing at all. The tool list has no branch-scoped permission,
  so `main` is protected by branch protection, not by a rule here.

## Config drift

`.github/workflows/claude.yml` is pinned in
`scripts/config-drift-baseline.json`, so a later edit to it fails CI unless the
baseline is regenerated in the same change:

```
npx tsx scripts/check-config-drift.ts --update
```

See [config-drift.md](config-drift.md).
