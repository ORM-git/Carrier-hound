# Ingest coverage: what a visit's write-share should be

A shard visit's **write-share** is the share of attempted sources that produced at least one written job:
count the `[Source Summary]` lines in the run log with `written>0`, divide by the number of those lines. It is
the coverage metric for the visit, not the row count: a visit that touches more boards with fewer rows each is
the point of the window change, so rows written per visit can fall while coverage improves.

Do not confuse it with `coverage.shard_progress.sources_with_rows`. That field is `fetched>0` - boards that
**answered**, not boards that **wrote** (`scripts/ingest.ts`, `sources_with_rows: summary.sources.filter((row) =>
(row.fetched || 0) > 0).length`). On the 22 Dec shard-5 visit it read 710/722 = 98% against a write-share of
505/720 = 70%. The two numbers are not interchangeable, and the field name invites exactly that mistake.

## The band, superseded 23 Dec 2026

The first reading, taken on the visits right after the visit-window change (36 -> 120 runs), was **43-60%**:
shard 0 55%, shard 1 60%, shard 10 43%. Those visits were run on a rotation that had largely caught up, so
almost every board they touched had been visited recently and had little new to write.

It is superseded because three consecutive visits then read well above it, all of them draining a promotion
queue:

| Date (UTC) | Shard | Attempted | Wrote >0 | Write-share | Rows written / fetched | unvisited_promoted | unvisited_deferred | stopped_by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 22 Dec 15:26 | 5 | 722 | 505 of 720 lines | 70.1% | 9,644 / 20,599 | 309 | 70 | deadline |
| 22 Dec 17:19 | 6 | 790 | 496 of 785 lines | 63.2% | 8,115 / 27,053 | 314 | 50 | deadline |
| 22 Dec 21:09 | 8 | 787 | 495 of 787 lines | 62.9% | 8,996 / 29,328 | 205 | - | deadline |

Three visits, not one, above 60% is not three outliers. A board nobody has visited in cycles writes nearly
everything it holds, so a visit that promotes hundreds of them is expected to write most of what it fetches. The
old band was calibrated on cycles that had caught up and had nothing to promote.

## The expectation: three observations, not a curve

This section replaced a promotion-count rule on 23 Dec 2026, the day after it was written, because a third visit
contradicted it. What stands is the observation and its range; what was withdrawn is the split into bands.

| Date (UTC) | Shard | Promoted | Write-share | Rows written / fetched |
| --- | --- | --- | --- | --- |
| 22 Dec 15:26 | 5 | 309 | 70.1% | 9,644 / 20,599 |
| 22 Dec 17:19 | 6 | 314 | 63.2% | 8,115 / 27,053 |
| 22 Dec 21:09 | 8 | 205 | 62.9% | 8,996 / 29,328 |

**What three visits support:** a visit promoting more than roughly 200 boards writes **about 63 to 70%** of the
sources it attempts. **What they do not support:** any mid-range rule or interpolation. The two points closest in
promotions - 314 and 205 - differ by a third in promotions and by three tenths of a point in write-share. A model
that survives one contrary point by being re-tuned is a model nobody can use, so the withdrawn text is kept below
rather than quietly rewritten.

**What would settle it:** a shard with under 100 promotions (the case the old band was built on), or two more
visits at either end of the range. Until then, treat 63-70% as a description of three visits, not a threshold.

**Promotions are not the lever; the deadline is.** All three visits wrote a similar absolute volume - 9,644,
8,115 and 8,996 rows - while promotions varied from 205 to 314. Every one of them stopped on `deadline`. The
variable that moves absolute writes is the time budget, not how many boards the queue promoted; the next person
looking for more rows should look there first.

The direction is still the useful signal: write-share rises while the deferred queue is being drained and falls
once the rotation is caught up. A falling write-share with a small promotion count is the healthy steady state,
not a regression.

### Superseded 23 Dec 2026: the promotion-count split

Kept for the record, not as guidance: 300+ promoted was to read as 60-75% (below ~55% worth a look), under 100 as
40-60% (below ~35% worth a look), and the range between was to be interpolated. Shard 8 at 205 promotions read
62.9%, inside what the rule assigned to the top band and far above the interpolated middle, so the rule was
withdrawn the next day.

## What consumes this

Nothing automated. No workflow, script or alert computes a write-share today: `scripts/ingest.ts` records
`unvisited_promoted`, `unvisited_deferred` and `sources_with_rows` in `coverage.shard_progress`, prints
`sources: N of M attempted, K returned rows`, and stops there. So re-basing the band needed no change to an
alert. **If a write-share alert is ever added, it must read the promotion count too**, or it will fire on
healthy catch-up visits and teach everyone to ignore it.

## What would make this measurable without reading logs

A `sources_with_write` field beside `sources_with_rows` in `coverage.shard_progress`, computed the same way the
log lines are counted (`summary.sources.filter((row) => (row.written || 0) > 0).length`). Then a visit's
write-share is a database read, and the field that means fetched>0 has a neighbour that means written>0 instead
of being mistaken for it. Proposed, not built.
