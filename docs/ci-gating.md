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


## The type check a lane can run before pushing (26 Dec 2026)

Two PRs died tonight on type errors that a compiler catches in seconds: `Cannot find name 'effectiveSortBy'`, `Cannot find name 'handleChange'`, and twice `Property 'jobs' does not exist` on a harness type. Each one cost a slot, a reviewer pass and a re-cut, and every one of them was checkable before the push.

The project-wide check cannot run on a small box: `npx tsc --noEmit` is killed even with `--max-old-space-size=4096`, because the box has **1,992 MB of RAM and one core** - no heap flag fixes that. The scoped check can:

```
git diff --name-only origin/main...HEAD -- '*.ts' '*.tsx'    # the files the branch touches
NODE_OPTIONS=--max-old-space-size=1600 npx tsc --noEmit -p <a tsconfig whose include is that list>
```

`tsconfig.lane.json` in this repository already exists for exactly this, and says so in its own header: *"`tsc -p tsconfig.json` is not runnable on a small machine... This is not a substitute for CI's project-wide check. It checks the route and its whole dependency graph... in about eight seconds."* It was written for that purpose and nobody was using it. Add the files a patch touches to its `include`, or generate the config from `git diff`.

**It runs in 13-15 seconds and it reproduces CI's text.** Proof, not a claim: on row 290's rejected head `707d4a5f` it prints

```
clearAllClearsSavedFloor.test.tsx(48,5): error TS2339: Property 'jobs' does not exist on type {...}
clearAllClearsSavedFloor.test.tsx(66,7): error TS2339: Property 'jobs' does not exist on type {...}
```

character for character as `Type Check (fast)` did in CI - 13 seconds locally instead of a slot, a reviewer pass and a re-cut.

**The rule this replaces a habit with:** no head goes up that has not come back clean from this check, and a lane that cannot run it says so in the PR body rather than letting CI be the first compiler. A source-text assertion is not a substitute either: a cell can pin a string that names a variable which does not resolve, and stay green on a file that does not compile. Render the thing and assert what the reader gets.
