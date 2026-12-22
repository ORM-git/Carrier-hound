# Payment copy claims

Every sentence on the payment path that tells a reader what will happen to their money must carry a citation this
repo can check. `scripts/payment-copy-claims.ts` enforces it; the register is `scripts/payment-copy-claims.json`.

## Why

Two user-visible copy defects landed on 22 Dec 2026 and neither was caught by a test.

1. The pricing page's policy copy promised auto-renewal for plans that never renewed, which is why
   `scripts/test-billing-autorenew.ts` now pins the policy pages.
2. The unconfirmed-order banner promised "a duplicate is refundable" while the published policy refunds only a
   duplicate debit on a single order, as a review inside 5-7 business days. That is a promise nobody had agreed to make,
   on the one screen where it gets quoted back by the first person who pays twice.

Both were written to sound helpful and neither was checked against what the system can do. Two in one day is a pattern,
so the check is a script rather than a review habit.

## What it checks

It reads every user-visible string and JSX text node under `src/components/billing` and `src/app/pricing` (not the
policy pages, which are the source of truth a claim is checked against, and not `src/app/api/billing`, whose strings are
error codes and log lines rather than copy).

A sentence is a **money claim** when it names money or access and asserts a money outcome - refund, sales final,
non-refundable, auto-renew, "another charge", "retried", "granted paid access". Every money claim must appear in the
register with:

- `backedBy.kind`: `policy` (a page that states the same rule), `route` (a handler that implements it), `control` (a
  page, component or test id a reader can reach), or `absence` (the artifact must *not* contain the phrase - the honest
  proof for a sentence that promises nothing will happen, such as "does not retry the charge");
- `backedBy.path` and `backedBy.phrase`: the artifact and the words that back the sentence;
- `why`: one line saying what the citation establishes.

The build fails when a money claim is unregistered, when a cited artifact is missing or no longer contains the phrase,
when an `absence` citation now matches, or when a register entry no longer matches any sentence in the source (a stale
entry is a check that is watching nothing). Two negative controls run inside the suite, so the checker cannot pass by
being broken.

Other sentences that mention money or access without asserting an outcome are counted and printed as INFO. They are not
enforced: the failure this guards against is a promise, not a noun.

## What it does not do

It does not decide whether a sentence is *true* - that is a human judgement, and the `why` field is where someone writes
it down. It enforces that every money claim has a citation, that the citation exists, and that the citation still
matches, so a claim cannot quietly lose its backing and a new claim cannot arrive without one.

## When the copy changes

Change the sentence, then change its register entry in the same patch. If the sentence is new, the suite fails until it
has a `backedBy` - which is the review. `npx tsx scripts/payment-copy-claims.ts --list` prints every sentence it found
with its file and line, and `--json` prints the same as data.
