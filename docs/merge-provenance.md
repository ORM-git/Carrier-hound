# How a merge lands here, and how to tell whether it did

Changes land on `main` as a merge commit pushed from a lane, not by pressing merge on the pull request. That works, and
it leaves a state that is easy to misread, so this page is the two-minute version of what to check.

## What the push leaves behind

- `main`'s tip is a merge commit whose first parent is the previous tip and whose second parent is the PR head. Its
  message reads `Merge pull request #N from ORM-git/<branch>`.
- The pull request object does not necessarily follow. It can still read `state: open`, `merged: false`,
  `merged_at: null`, `closed_at: null` while its head is already an ancestor of `main`. #3032 is the worked example:
  merge commit `ac176c05` at 10:19:15 on 21 Dec 2026, head `b57b265d`, and the PR still open afterwards.
- The push carries no record, so a record for such a merge has to be written afterwards. That is allowed, as long as it
  says it was written after the merge and carries the timestamps that prove the order.

## How to tell whether a PR is still outstanding

Run these three, in this order, before treating any PR as pending:

```
git fetch origin main
git merge-base --is-ancestor <pr-head-sha> origin/main   # exit 0 means the change is in, whatever the PR says
git log -1 --format='%H %p %ci %s' origin/main           # the merge commit, its two parents, and when it landed
```

Then read `/commits/<pr-head-sha>/check-runs` for the green that justified it.

## The rule that follows

Never merge a PR whose head is already an ancestor of `main`. At best the merge is a no-op; at worst it produces an
empty diff that someone has to spend an hour explaining. When a PR looks open but its head is in `main`, the honest
state is "landed, PR state stale", and that is what the record on the PR should say.
