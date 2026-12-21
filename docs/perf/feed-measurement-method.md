# Measuring the For You feed

A method note, not a behaviour change. Nothing here changes what the route does; it changes what a
measurement of the route is allowed to claim.

The feed answers with three different pages under one URL, and two of them are degraded. They look
alike on screen, they are described by three different sentences, and a number taken from one of them
says nothing about the others. Every conclusion in this file exists because a measurement was taken
without naming which page it came from.

## 1. Name the answer before you quote a number

A score distribution, a latency figure, or a "the page looked healthy" claim must name which answer it
came from. Read it from the notice's `data-testid`, never from its wording:

| testid                   | answer                                                                           |
| ------------------------ | -------------------------------------------------------------------------------- |
| _(no notice)_            | **ranked** - the reader's own pool, scored and ordered                           |
| `feed-degraded-deadline` | **deadline-fallback** - the request bound fired; newest rows corpus-wide, scored |
| `feed-degraded-pool`     | **pool-timeout** - the pool read capped; the ladder answered                     |
| `feed-degraded-scores`   | **scores-unavailable** - rows served without a computed score                    |

There are three different sentences in `FeedDegradedNotice.tsx`, and they are copy: copy changes. A
lane matched one of those sentences, classified a `pool-timeout` page as healthy, and reported a
scoring collapse that did not exist. The testid is the stable signal.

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

- **The index is not the feed's lever.** The strict read already uses
  `jobs_type_country_active_idx` (`job_type, country_code`) with `country_code = 'IN'` as an Index
  Cond and no seq scan: 500 rows after removing 531, 1,113 shared buffers, 477ms cold, 5ms planning.
  Work model and salary cannot be index conditions by their shape - OR-with-NULL, negated `ilike`,
  and a 20-disjunct currency x period expansion for the salary floor - and the planner proves it by
  building a BitmapOr of three scans on the same index when index scans are forced off.
- **The payload is not the lever either.** The Pro strict pool moved **1,183,207 characters in
  1,155ms** while the Free plain pool moved **565,254 in 1,270ms**: twice the bytes in less time. On
  this path bytes do not predict duration.
- **The select list is already what scoring reads.** Every one of the twenty base columns is read by
  the ranking path, plus `description` / `skills` / `scoring_inputs` for the readers whose score reads
  them. Cutting it to what a card renders would break the score for the 500 rows it ranks.
- **A smaller slice is cheaper, and it is a product decision.** Narrowing the ordered read by filter
  moved it 200-580ms (a 7-day window about 484ms), at the cost of what the reader sees.
- **The pool read is the phase, not the query.** SQL executes in 44-115ms; the pool phase is
  1,200-1,800ms because of the round trip for 500 rows. `poolshape;dur=...;desc="rows=N,bytes=N,kind=ok"`
  reports both, and a capped read reports `rows=0, kind=timeout` because it counts what arrived.
