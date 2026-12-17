# Picking up a carry PR: check the shape before you rebuild

Two rules, both learned by rebuilding something that should have been closed. They apply before any code is written on a PR that has been sitting open while main moved.

## 1. A "rebuild" needs its shape checked against the current code first

A PR's description is written against the shape it was built on. That shape may not exist any more, and then the branch is not a rebuild, it is inert.

Check the interface the branch reads and the tests that pin it. If the field it gates on is gone, the branch cannot fire, and the right outcome is a close that names what replaced it.

**Example, #2158 (16 Dec 2026).** The PR gated a card's match label on `matchBreakdown.role`, so a row whose role part was zero would claim no tier. Main's `MatchBreakdown` is `skills`, `experience`, `seniority`, `industry` plus `recency` (`src/lib/jobs/displayScore.ts`, pinned by `displayScore.test.ts`), and the number itself is those four stated parts with no base (`src/lib/jobs/recommendations.ts`, "the number is the four parts and nothing else"). There is no `role` to read, so the gate would have received `undefined` on every row. Closed rather than rebuilt.

## 2. Check whether main already decided the rule

Before rebuilding a rule into a new shape, search main for the rule itself. It may already be there under a different name, and often stricter than the branch.

Read the comments in the file, the tests that pin the behaviour, and the commit that introduced it. If the behaviour is on main, close naming that commit.

**Example, #2151 (17 Dec 2026).** The PR made the deadline fallback stop telling a Pro reader they were Free. `ba1d9d49c` ("fix(feed): an entitlement read that cannot be made is retryable, not masked") had already made that path establish the plan before serving rows, serve the Pro shape when it can, and answer a retryable 503 when it cannot. That is stricter than the branch, which answered masked. Closed rather than rebuilt.

## What "checked" means here

- Read the current interface, not the one in the PR diff.
- Find the test that pins the current behaviour and read what it asserts.
- Find the commit that introduced the current behaviour, so the close can name it.
- If none of that settles it, say "not proven" and leave the PR open. A close without a named containing commit is not a close.
