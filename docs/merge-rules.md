# How a change reaches main

This file is the written form of the merge rule, kept here because the rule has now been lost three times
in one week to an edit that nobody noticed: a prompt paragraph overwritten, a rationale comment deleted
with the code it explained, a page rebuilt without the rule that kept it off a page. Code that enforces a
rule is the rule; this file is what a person reads before changing that code, and what an agent reads
instead of trusting its own memory of tonight.

If this file and `.github/workflows/review-gate.yml` disagree, the workflow is what happens and the file is
a bug.

**Read this as a description of what people do today, not of what the repository enforces.** The
`review-gate` workflow posts a check that says whether a head carries a GO, but that check is **not a
required status check on main yet**, so nothing stops a merge that ignores it. Until it is required, every
rule below is held by the keeper and by the person merging, and the only thing that fails closed on its own
is the script the keeper runs before each merge.

## Landing a change

- **Land only by `PUT /repos/ORM-git/Carrier-hound/pulls/{n}/merge` with `merge_method: "merge"`.** Never
  push to main. A push to main skips every check below at once, and there is no record of who skipped
  what.
- **A verdict counts only at the head it names and the base it names.** A GO for an older head is dead the
  moment a new commit lands. This is why every head announcement carries a nonce: the nonce binds the
  verdict to the head it was issued for, so a stale GO cannot be mistaken for a fresh one.
  **The head half of that is checked by `review-gate.py`; the base half is not.** The gate compares the
  verdict's head against the live head and prints the base it names, nothing more. The base comparison is
  the keeper's, done in `mg.py` before every merge: it compares `base...main` against the pull request's
  own file list and refuses when they overlap. Making the gate do it too is worth doing and is not done.
- **When the pull request's base lags main**, compare `base...main` against the pull request's own file
  list. An empty overlap keeps the verdict valid across merges from the same batch; the moment two cards
  in a batch touch the same file, the later one needs a re-sign at its new base.
- **A GO whose body states a condition is conditional.** Read the whole body. If the condition is not met,
  the GO is not a GO yet - ask, do not merge and explain afterwards.

## What counts as green

- **Only `success` is evidence.** `cancelled`, `neutral` and `stale` are never green, and a cancelled check
  is not a pass.
- `skipped` counts for exactly two checks, both by design: `CodeRabbit` and `SBOM Generation (CycloneDX)`.
- The aggregate `Build, Lint & Test Suite` must exist and read `success`, and these three contexts must be
  `success` at the head being merged: `Build, Lint & Test Suite`, `Dependency Audit Baseline`,
  `Secret Scanning (Gitleaks)`.
- **A local pass is never a green.** The suite that matters is the one at the head, run by CI.

## A red at the head stays red

A re-run does not lift a red, and neither does recomputing the merge ref: this CI checks out the pull
request head's own tree, so a card cut before a fixture fix cannot go green at that head. A card needs a
new head - a rebase or a new commit - and a fresh nonce.

The corollary that has cost the most time: **a generated file that conflicts is regenerated through its
own writer, never hand-resolved.** Goldens are re-captured with their write hook and the diff is classified
by kind; a pure allowance is all-added keys of one name, and any `changed` value needs explaining.

## The verdict

The reviewer's verdict is the first line of a comment:

```
VERDICT GO pr=<number> head=<sha> base=<sha> sig=<nonce|head-bound>
```

- The head must be a prefix of the live head.
- `sig` must be a nonce that a `review request:` comment issued **for that same head**, or the literal
  `head-bound`, which the reviewer uses when no nonce names the head it read.
- The newest verdict wins, by comment time. Resolve duplicates by newest verdict and head match, never by
  the absence of a NO-GO.
- A withdrawal is its own form - `VOID pr=<number> head=<sha>` - and voids any verdict before it. Prose
  containing the word "dead" does not.
- Requests and verdicts must come from an owner, member or collaborator. A stranger on a public pull
  request cannot mint a nonce and sign it.
- **A known limit: the gate does not refuse a verdict from the pull request's own author.** The check for it
  exists, behind the repository variable `REVIEW_GATE_DENY_SELF_VERDICT`, and it is **off**. It cannot be on
  while the reviewer and the person who cuts the branch are the same account, because then every verdict
  would be refused and every merge would block. Until they are separate identities, "the reviewer is not
  the author" is a fact about how work is handed out, not something the gate can check.

## The emergency path

`review-gate-override.yml` is the only way around the gate: a dispatch with the pull request number, the
head sha you read, and a reason. It posts the check as success with the reason and your login in the
summary. An override nobody can read afterwards is not an override, it is a silent bypass - so the
artefact is the point, and an admin merge past a red check is not the path.

## Standing holds

These do not expire and are not a queue: never merge #3103, #2784, #3084, #1457; #3524 only after #3523;
#3538 only after #3537 is live; #3539 only after six shards recover; #1106 is parked; migration prefix
`20261225e` is out at any hash. The transient holds of the day live in the queue notes, not here, because
a list that goes stale in this file is how a hold gets missed.

## Why any of this is written down

Every rule above exists because something went wrong without it:

- The Footer came back onto `/about` because the owner's 6 December decision that it appears on the
  landing page only lived in a conversation, not next to the page.
- `#4120` deleted the 24 December block explaining why a card must never print the legacy `category`,
  which is the only record of a live bug that took a day to find.
- A prompt paragraph carrying the merge rules was overwritten by an edit that looked like it was adding a
  queue entry, and the keeper ran for an hour with the rules gone from its instructions - the merges were
  still correct only because the script that performs them checks the same rules in code.

So: when a change removes the comment that explains a rule, the rule moves with the code. When a rule
matters to more than one agent, it lives in a file like this one. And when a rule can be enforced by
something that runs, enforce it there instead.
