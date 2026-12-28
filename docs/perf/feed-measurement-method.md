# Measuring the For You feed

A method note, not a behaviour change. Nothing here changes what the route does; it changes what a
measurement of the route is allowed to claim.

Line numbers and cap values are as of commit `4661b190b` (21 Dec 2026, 09:13 IST), except where a
measurement names the build it was taken on. Where a number moved, both states are given with the
commit each belongs to.

The feed answers with five different pages under one URL, and four of them are degraded. They look
alike on screen, they are described by five different sentences, and a number taken from one of them
says nothing about the others. Every conclusion in this file exists because a measurement was taken
without naming which page it came from.

## 1. Name the answer before you quote a number

A score distribution, a latency figure, or a "the page looked healthy" claim must name which answer it
came from. Read the reason from the response's `x-cm-degraded` header first - the route sets it and it
is the reason itself - then confirm it on the page by `data-testid`, never by wording:

| `x-cm-degraded`      | testid on the page       | answer                                                                            |
| -------------------- | ------------------------ | --------------------------------------------------------------------------------- |
| _(absent)_           | none of the four         | **ranked** - the reader's own pool, scored and ordered                            |
| `deadline-fallback`  | `feed-degraded-deadline` | **deadline-fallback** - the request bound fired; newest rows corpus-wide, scored  |
| `scores-unavailable` | `feed-degraded-scores`   | **scores-unavailable** - the reader's rows, served without a computed score        |
| `preview-fallback`   | `feed-degraded-preview`  | **preview-fallback** - the search could not be answered; a general recent list     |
| `pool-timeout`       | none since row 270       | **pool-timeout** - the pool read capped; ranked by score or saved role, the filters kept |

`FeedDegradedNotice.tsx` renders four reason sentences (`deadline-fallback` line 56,
`scores-unavailable` 80, `preview-fallback` 103, `pool-timeout` 124 on `4661b190b`; the last was
deleted on 27 Dec, when that page became ranked) plus a default one, and they are copy: copy changes. A lane matched one of those sentences, classified a
`pool-timeout` page as healthy, and reported a scoring collapse that did not exist. The testid is the
stable signal.

Two traps this table exists to close:

- **A missing testid is not ranked.** The route also answers `pool-timeout-fallback`,
  `pool-timeout-empty` and `continuation-timeout`, and `pool-timeout` since row 270, and the component has no testid for any of them:
  those pages fall through to the default sentence. So a page carrying none of the four testids while
  `x-cm-degraded` is set is a degraded page whose shape the component does not name, and the header is
  the only thing that says so.
- **`feed-degraded-wider` is a wrapper, not a signal.** It is on every branch, including the ranked
  default, so its presence says nothing about the answer.
- **An unlisted `x-cm-degraded` value is degraded until its notice is read.** Name the header value in
  the note, and never classify a value that is not in this table as ranked. The route already emits
  more values than `FeedDegradedNotice.tsx` names - `deadline-empty`, `pool-timeout-fallback`,
  `pool-timeout-empty`, `continuation-timeout`, `entitlement-unknown`, `tail-unavailable` and
  `unnamed` among them on `5ca5a84ba` - and a table of nine will be wrong by the next merge. The rule
  survives additions; the table does not.

No flag, no measurement.

## 2. A degraded page also says where its answers came from

`x-cm-answers-source` is set on any answer that composes through `cheapDegradedResponse`:
`resolved`, `resolved-empty`, `cache`, `read`, or `none`. It separates two defects that look
identical on screen:

- **the answers were missing** (`none`, `resolved-empty`) - the score could not use the reader's
  profile at all, so every card collapses to the same number; and
- **the answers were there** (`resolved`, `cache`, `read`) and the rows still scored low, because a
  degraded page serves the newest rows corpus-wide rather than the reader's matching rows.

Measured 21 Dec on four deadline-fallback answers: `resolved` on all four. So the flat block of low
scores on those pages was the second defect, not the first. The score's parts max at **skills 35,
experience 30, seniority 20, industry 15, recency 5** (`BREAKDOWN_MAX`, `displayScore.ts`), which is
why a page of rows with no matching parts reads as a block of 35s.

The same reader gives the second defect directly: in a 33-read Free series on build `7eb675f77fb2`
(21 Dec 04:00-04:04 UTC), the two degraded reads served a newest `first_seen_at` of 03:27:23 and
03:27:07 UTC, while all 31 ranked reads served 02:30:22. Degraded pages take the newest rows
corpus-wide; the ranked page takes the reader's own matching pool. A degraded page is a different
selection, not just a different order.

## 3. Compare rates, not medians

The same unchanged ordered query on the same plan measured **8,631ms cold with the ingest writing and
184ms warm** - a 47x spread on cache state and concurrent load alone. Every filter set re-measured
within ninety seconds of itself, all pool-cache misses, swung 1,155 to 1,805ms.

So an acceptance criterion of "p50 before against p50 after" cannot detect a change smaller than that
noise, which is every change we have shipped this week. Use instead:

1. **Primary: a counted rate.** A fixed read count before and after, reported as counts by answer kind
   (ranked / deadline-fallback / pool-timeout). A discrete rate over a fixed count is comparable; two
   medians of a 55%-swing distribution are not.
2. **Secondary: latency, split.** Cold (`poolcache desc="miss"`) and warm (`hit`) populations
   reported separately with their ranges, never pooled into one number, and never as the headline.
3. **Ingest state, per sample.** The corpus's newest `first_seen_at` frozen across a sample means no
   writes landed during it; an advancing one means the ingest was writing. One extra request per
   sample, and it is the difference between "the read got slower" and "the ingest was running".

## 4. What is already settled, so nobody re-derives it

- **The index is not the lever for the requests measured.** The strict read already uses
  `jobs_type_country_active_idx` (`job_type, country_code`) with `country_code = 'IN'` as an Index
  Cond and no seq scan: 500 rows after removing 531, 1,113 shared buffers, 477ms cold, 5ms planning.
  Work model and salary cannot be index conditions by their shape - OR-with-NULL, negated `ilike`,
  and a 20-disjunct currency x period expansion for the salary floor - and the planner proves it by
  building a BitmapOr of three scans on the same index when index scans are forced off. That holds for
  the requests measured here, which carry no Job Type selection: with a job type selected, the
  OR-of-equalities chain defeated `job_type` as an index condition until #3028 rewrote it as `= ANY`
  (30,226 rows walked through a BitmapOr), so a before-and-after measurement across that merge is not
  comparable.
- **The payload is not the lever either.** The Pro strict pool moved **1,183,207 characters in
  1,155ms** while the Free plain pool moved **565,254 in 1,270ms**: twice the bytes in less time. On
  this path bytes do not predict duration.
- **The select list is already what scoring reads.** Every one of the twenty base columns is read by
  the ranking path, plus `description` / `skills` / `scoring_inputs` for the readers whose score reads
  them. Cutting it to what a card renders would break the score for the 500 rows it ranks.
- **A smaller slice is cheaper, and it is a product decision.** Narrowing the ordered read by filter
  moved it 200-580ms (a 7-day window about 484ms), at the cost of what the reader sees.
- **The pool read is the phase, not the query.** SQL executes in 44-115ms; the pool phase is the round
  trip for 500 rows - measured 1,152ms on a Pro reader and 2,562ms on a Free reader with saved
  filters. `poolshape;dur=...;desc="rows=N,bytes=N,kind=ok"` reports both, and a capped read reports
  `rows=0, kind=timeout` because it counts what arrived.

## 5. Read `Server-Timing` by exact entry name

The header carries many entries and several of their names contain one another: `prepool;dur=`,
`prepoolauth;dur=`, `prepoolreads;dur=`, `prepoolprefs;dur=` all contain the substring `pool;dur=`.
A regex for the pool entry therefore matches `prepool` first and reports the profile/answers
preparation (361-426ms) as the pool (1,127-1,158ms). A degraded read was quoted this morning as
"pool 793ms against an 1,800ms cap", which reads as the cap sitting below a normal pool; 793 was
`prepool` on that read and the pool entry was never read. Split the header on commas and compare the
entry name exactly. The entries that matter on this route: `prepool` (preparation), `pool` (the pool
read, equal to `poolcache` on a miss), `strict` (pool plus compose), `soloArm`, `builder`, `app`,
`serialized`.

Signing a series in from inside the page is the other trap. This route authenticates with
`Authorization: Bearer`, not the session cookie, so `fetch(..., {credentials: "include"})` from a
signed-in page is an anonymous request - it answers `isPro: false`, `personalized: false`, and
`scoreBasis: "not-computed"` on every row. Read the access token out of the `sb-<ref>-auth-token.*`
cookies and send it as a bearer, then check `isPro: true` in the body before trusting the sample.

## 6. The cap's headroom on Pro is the defect's shape

Measured 21 Dec 03:47-03:48 UTC, signed-in Pro, bearer, For You page 1 pageSize 25, 12 reads, build
`b64e701ed051` (before #3023):

- prepool p50 **368ms** (361-426)
- pool p50 **1,152ms** (1,127-1,158), `poolcache desc="miss"` on every read
- strict p50 **1,203ms** (1,174-1,254)
- wall p50 **2,446ms** (2,398-3,341)
- 12 of 12 ranked, 25 of 25 rows scored `computed`, no degraded header

The cap on the build these numbers were taken from - `b64e701ed051`, commit `cd8b97d92` - was
`STRICT_SLOW_MS = min(1800, floor(TIER_BUDGET_MS / 3)) = 1,800` at `route.ts:1549`, with
`TIER_BUDGET_MS = 5,500` and `pool-timeout` set at `route.ts:2003` and `2080` after the strict read is
raced against that cap at `route.ts:1910`. On Pro the pool therefore had roughly **600ms** of headroom.
The Free account's saved filters resolve more terms and push the same pool past 1,800ms, which is where
a 30-of-30 `pool-timeout` baseline comes from: a cap that sits above a Pro pool and below a Free one.

On `4661b190b` (the merge of #3023, 21 Dec 09:13 IST) the cap is derived instead:
`STRICT_CAP_CEILING_MS` at `route.ts:1553` is `RECOMMENDED_STRICT_CAP_MS`, 3,500 by default, and
`STRICT_SLOW_MS = min(STRICT_CAP_CEILING_MS, TIER_BUDGET_MS, TIER_BUDGET_MS - CONTINUATION_QUERY_FLOOR_MS)`
at `1554` evaluates to `min(3,500, 5,500, 4,000) = 3,500`; the two `pool-timeout` assignments move to
`2013` and `2090`. Against that cap the Pro pool measured above has about **2,350ms** of headroom. A
before/after comparison has to name the commit on each side, or it compares two caps and calls the
difference a latency change.

Two consequences for measuring the cap change:

- **A Pro series cannot show it.** Pro was ranked on 12 of 12 reads here and 33 of 33 in a longer
  series the same morning, so a higher cap has nothing to remove there. The before/after comparison has
  to run on the Free account with its saved filters.
- **Expect a mix change, not a latency change.** Raising the cap should move reads from `pool-timeout`
  to ranked while wall time stays where it is. Report the counted rate; a wall p50 that moves 100ms on
  this distribution means nothing.

An anonymous read of this route answers `matchScore: null` and `scoreBasis: "not-computed"` on every
row, so an anonymous ~840ms is a read with the scoring work absent, not the same work done faster.
Never quote an anonymous latency as the healthy target for a signed-in reader.

### After the cap change, on the reader the baseline was taken on

Same account and same filters as the 30-of-30 `pool-timeout` baseline, 33 reads, build `7eb675f77fb2`
(commit `4661b190b`, the #3023 merge), freeze finished and not running:

| answer kind              | before (build `26b23e6aae98`) | after (build `7eb675f77fb2`) |
| ------------------------ | ----------------------------- | ---------------------------- |
| ranked                   | 0 of 30                       | **31 of 33**                 |
| `pool-timeout`           | 28 of 30                      | 0 of 33                      |
| `pool-timeout-fallback`  | 0                             | 1 (read 2)                   |
| `deadline-fallback`      | 2 of 30                       | 1 (read 1)                   |

The ranked reads on the after build: pool p50 **2,562ms** (2,497-2,729), strict p50 **2,605ms**,
prepool p50 855ms, app p50 3,976ms, wall p50 **4,143ms** (3,711-4,936), 25 of 25 rows scored on every
read. The pool sat 762ms above the old cap and 938ms below the new one, which is the whole defect: the
pool did not need to be faster, it needed a cap above its own duration. Wall time barely moved (4,143
against 4,590 before), so this is a mix change and the mix is the number to quote.

Two caveats, both measured. Both survivors are cold-start reads - the first read of the session - so
the cap fixed the steady state and not the cold start. And the second survivor's pool was **3,504ms**,
the new cap to within 4ms: 3,500 is right for a warm pool at 2,550 and marginal for a cold one, which
makes the cap the binding constraint on a cold first read rather than a routine one.
