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
