## What this changes

<!-- What behaviour changes, not which files. If the diff is bigger than this description, the branch is probably stale. -->

## Before you ask for review

- [ ] **Read your own diff from the merge-base, never from `main`.** `git diff $(git merge-base origin/main HEAD) HEAD` is what this PR changes; `git diff origin/main HEAD` on a branch that predates a merge shows that merge's work as removals, so it reads as a revert when it is only staleness.
- [ ] To see what will actually land, merge main in and diff the merged tree: `git merge --no-commit --no-ff origin/main && git diff origin/main; git merge --abort`.
- [ ] Green on the current head, not on an earlier one.
- [ ] Every claim in the description survives looking at the thing it describes.
