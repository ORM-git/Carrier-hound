# How a merge lands here, and how to tell whether it did

Changes land on `main` through the pull-merge endpoint, as a merge commit whose first parent is the previous tip and
whose second parent is the PR head. The endpoint closes the PR as part of the merge. That part is reliable. What is not
reliable is the read you take afterwards, so this page is the two-minute version of how to settle it.

## Settle a PR's state before you act on it

Run these, in this order, and trust the last one:

```
git fetch origin main
git merge-base --is-ancestor <pr-head-sha> origin/main   # exit 0 means the change is in, whatever any API said
git log -1 --format='%H %p %ci %s' origin/main           # the merge commit, both parents, and when it landed
```

Then read `/commits/<pr-head-sha>/check-runs` for the green that justified it, and `/repos/.../pulls/<n>` with a
cache-busting parameter when you need the PR object itself.

## Never merge a PR whose head is already an ancestor of `main`

At best the merge is a no-op, at worst it produces an empty diff that someone has to spend an hour explaining. The
ancestor check above is the test, not the PR's `state` field.

## Every merge gets a record, and it is written afterwards

A merge through the endpoint does not carry a record, so the record is posted after it. That is allowed, and it stays
honest as long as it says it was written after the merge and carries the facts that prove the order: the head, the base
(`refs/heads/main`), the composed tree, the green set with the time it was read, and the merge commit with its time.

## Why this page exists: a cached read, not a stale PR

On 21 Dec 2026 a cached read of #3032 said `state: open`, `merged: false`, `closed_at: null` while the API said the PR
was merged at 04:49:16Z as `ac176c05`. The merge was fine. The read was stale, and it was about to be written into a
document as a worked example of a PR that had been left open by a pushed merge. It was the second cached read to mislead
someone here the same day: the version endpoint served an old build to one lane and the new one to another, and both
were told as fact.

The lesson is not "pushed merges leave PRs open". It is that a read of live state is evidence only at the moment it is
taken, and that a cached or lagging read is indistinguishable from a true one until it is checked against something
authoritative. Re-read before you act, and prefer the repository's own objects (an ancestor check, a commit's parents
and date) over any listing that can lag.

See also `docs/ci-pinned-artifacts.md`: every file whose committed copy a check compares, which check reads it, and the
command that regenerates it.
