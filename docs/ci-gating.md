# What a green pull request has to show

The gate branch protection knows is the single `Build, Lint & Test Suite` check, which passes only when every job above it passed. A pull request whose checks are only the Cloudflare Pages rows (`Header rules`, `Redirect rules`, `Pages changed`) has **not been tested** - those are deploy previews, not the gate.

## A `pull_request` event can be dropped (observed 22 Dec 2026)

PR #3201 was opened 36 seconds after its branch was pushed, touching a file `ci.yml` triggers on, with no `paths` filter anywhere in the workflow - and it received **no CI run at all**. Not queued, not skipped, not `action_required`: the check-suites on that head SHA were the Pages checks and an unrelated `workflow_dispatch`, with no `github-actions` pull_request suite.

Ruled out at the time, with evidence:

- **a paths filter** - `grep paths .github/workflows/ci.yml` returns nothing, and the trigger block is `push: branches: [main]`, `pull_request: branches: ['**']`, `workflow_dispatch`;
- **an approval gate** - an `action_required` run would still exist and appear in the checks list; none did;
- **a class of ungated token-pushed branches** - a control appeared two minutes later: PR #3202, same repository, same token, same kind of change, and its CI ran three seconds after it was opened.

So it was one dropped event rather than a filter, and it cannot be fixed from the repository. What can be done about it:

1. **Treat a PR with only Pages checks as untested.** It has not run the gate, whatever the green ticks suggest.
2. **Dispatch CI on the branch ref** to get a real run on the real SHA:

```
gh workflow run ci.yml --ref <branch>
```

3. **Say in the PR that it was dispatched and why**, so the next reader does not conclude the PR triggered CI normally and start trusting the absence.

This reads as paranoia until it happens to a branch that matters, which is why it is written down rather than remembered.

### It happened twice, on the same PR (22 Dec 2026)

The drop above is not a one-off. #3201 was closed and reopened the same afternoon to force a fresh `pull_request` event, and again **no run appeared** - same PR, same head SHA `5c73dedb`, two drops on one pull request.

What did produce runs on that head:

- `workflow_dispatch` on the branch ref - a real run, but on the branch alone, not on the tree GitHub would merge;
- a **push** to the branch - this created a `pull_request` run immediately (`51050657416`), so the trigger is not broken for pushes.

So the pattern is worth knowing in both directions: an open or a reopen can silently produce nothing, and a push to the same branch reliably does. If a PR needs a run against current `main`, push the refreshed head rather than reopening the PR, and do not read a reopen as "CI was asked for and passed".


## A green reading can be green on files it never compiled (26 Dec 2026)

Two ways a scoped type check passes without having looked at the code. Both were found the same night, in two lanes, on the same class of mistake.

1. **The inherited `include`.** A `tsconfig` written with only `files` set still inherits the repository's own `include`, so tsc compiles the whole app - on this repository that is the full tree on one core, and it dies before it reports anything. The config has to carry `include: []` beside the explicit `files` list.
2. **The untracked file.** `git diff --name-only` does not list untracked files. A patch applied to a worktree and gated **before it is committed** is therefore gated without the files it adds: five of eight heads in one lane were read that way and came back clean on an incomplete reading. Either commit before gating, or add the untracked half to the list.

The shape that avoids both:

```
BASE=origin/main
{ git diff --name-only "$BASE"...HEAD; git ls-files --others --exclude-standard; } \
  | grep -E '\.(ts|tsx)$' | sed 's|^|  "|; s|$|",|'
```

with `"include": []` and that list as `"files"` in the config beside it. Reading a committed `HEAD` removes the second trap by construction rather than by care, which is the only version of it worth writing down.

A check that passes because it never looked is the same class of mistake as a cell that passes because it cannot fail. **Prove the gate fails before trusting it** - plant a deliberate type error and confirm it is reported at the exact line, then remove it.

## What a deploy can tell you, and what it cannot (26 Dec 2026)

- **The Cloudflare token in the vault is narrower than its name.** `GET /user/tokens/verify` answers active, and `GET /accounts` returns an empty list - no account-level permission, so every Pages deployments endpoint is unreachable, because each one needs an account id in the path. Pages deployments cannot be listed and a deploy cannot be re-triggered from here. The only re-trigger available is a push, which is the thing not to do while a build is in flight.
- **`/api/version`, cache-busted, is the only window into whether a deploy happened.** It cannot say why one did not.
- **A build can take ten and a half minutes and be healthy.** Builds measured on 26 Dec ran from about one and a half to ten and a half minutes; the slow one was not wedged and landed on its own. Do not read a slow build as a broken one, and do not push to "fix" it.
- **A push to `main` while a build is in flight can supersede that build.** Merge one at a time and confirm `/api/version` between merges. Two merges two and a half minutes apart were enough to have the second build replace the first.
