# What may and may not stop the relaxation ladder

`/api/jobs/recommended` relaxes the reader's filters one rung at a time when the strict set runs out, and every widened
row says which filter gave way. Three things can stop that. Two things that look like reasons are deliberately **not**
reasons. This file exists so the next change does not quietly re-add them.

Code: `src/app/api/jobs/recommended/route.ts`, `skipTierContinuation` (around line 1460) and the rungs it guards.
Order and labels: `src/lib/jobs/relaxationLadder.ts`.

## The three real reasons to skip the rungs

1. **`dbPaging`** - the DB-paged keyset path builds its page in the database; the rungs are that path's own work.
2. **The page is already covered** (`cappedJobs.length > to + 1`) - nothing is missing, so nothing gives way. This is
   also why a full first page answers `relaxed: null`: that is correct, not a disabled ladder.
3. **The request's tier budget is spent** (`tierBudgetLeftMs <= 0`) - the deadline has passed, so a rung query could
   not finish in time to be served.

## Two things that are NOT reasons, and why

- **A slow strict pool is not a reason.** Latency buys a *smaller tier budget*, not no tiers. The version that treated
  a slow pool as a skip reason was the case that most needed the ladder - a short, slow strict pool - and it produced a
  feed that looked empty (owner photograph, 14 Dec: three cards under a saved Full-time filter on the match sort).
- **A degraded pool is not a reason.** The plain-pool fallback is what a strict pool that ran out of its cap degrades
  to, and it is a SHORT page: the strongest case for continuing, not a reason to stop. The rows it did return are kept.

## Where this is pinned

- The comment at the `strictSlow` / `skipTierContinuation` block states both non-reasons with the measurement behind
  them.
- `src/app/api/jobs/recommended/__tests__/tierContinuation.test.ts` covers the ladder's own behaviour; the short
  cursor page case (owner 14 Dec, "Wo niche nhi jaa rha he") is the one that showed a page could end with rungs left.

## The `page` parameter differs between the two feed routes (22 Dec 2026)

`/api/jobs/search` refuses a bare `page` above `MAX_OFFSET_PAGE` (100) with a 400, `code: OFFSET_PAGE_OUT_OF_RANGE`,
`reason: offset-page-out-of-range` and a `howToContinue` that points at `nextCursor`. The refusal only fires when no
cursor is sent: a request carrying both a number and a cursor is served from the cursor.

`/api/jobs/recommended` has no such bound. Its pool is capped (`RECOMMENDED_POOL_SIZE = 500` rows per arm read) and it
relaxes rungs beyond that, so a page number cannot run the offset away the way it could on the search route - the
ladder simply exhausts (a recorded live walk served 1,590 rows before `hasNextPage: false`).

The two contracts therefore differ for the same parameter. Nothing carries a page number from one route to the other
today, so nothing breaks; the reason to write it down is that the difference is silent, and a client that starts
passing a `page` across would change behaviour without changing a line of its own code. If the recommended route ever
gains a bound, it should use the same code, reason and `howToContinue` as the search route rather than a second
vocabulary for the same refusal.
