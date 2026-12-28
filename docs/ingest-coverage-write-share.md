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

It is superseded because two consecutive visits then read well above it, both of them draining a promotion
queue:

| Date (UTC) | Shard | Attempted | Wrote >0 | Write-share | Rows written / fetched | unvisited_promoted | unvisited_deferred | stopped_by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 22 Dec 15:26 | 5 | 722 | 505 of 720 lines | 70.1% | 9,644 / 20,599 | 309 | 70 | deadline |
| 22 Dec 17:19 | 6 | 790 | 496 of 785 lines | 63.2% | 8,115 / 27,053 | 314 | 50 | deadline |

Two visits, not one, at 300-plus promotions and above 60% is not two outliers. A board nobody has visited in
cycles writes nearly everything it holds, so a visit that promotes several hundred of them is expected to write
most of what it fetches. The old band was calibrated on cycles that had caught up and had nothing to promote.

## The expectation, read against promotion count

Judge a visit against how much of its slice it had to promote, not against a fixed percentage:

- **300 or more promoted:** expect **60-75%**. Below ~55% on a visit with this many promotions is worth a look,
  because the promotions are the boards most likely to have something to write.
- **Under 100 promoted:** expect **40-60%**. Below ~35% is worth a look - that is a caught-up rotation failing to
  find new rows, which points at fetching or mapping rather than at the rotation.
- **Between:** interpolate; the number that matters is whether the visit's promotions were actually written, not
  whether it landed inside a band.

The direction is the useful signal: write-share rises while the deferred queue is being drained and falls once
the rotation is caught up. A falling write-share with a small promotion count is the healthy steady state, not a
regression.

## What consumes this

Nothing automated. No workflow, script or alert computes a write-share today: `scripts/ingest.ts` records
`unvisited_promoted`, `unvisited_deferred` and `sources_with_rows` in `coverage.shard_progress`, prints
`sources: N of M attempted, K returned rows`, and stops there. So re-basing the band needed no change to an
alert. **If a write-share alert is ever added, it must read the promotion count too**, or it will fire on
healthy catch-up visits and teach everyone to ignore it.

## The cycle counter, and what it counts (28 Dec 2026)

`coverage.shards_remaining` used to be arithmetic on `covered_shards`: the shards a cycle's fires set out to
cover, carried forward from fire to fire. Every fire on 27 Dec ended at the deadline at 101.5-104.9 minutes, so
no shard finished its slice - and the counter advanced on every one of them and read `0 remaining` on a cycle in
which nothing had been covered. A declaration is not coverage.

It is now derived from `shard_progress.complete`, the field the fire itself writes when it ends:

| Field | Means |
| --- | --- |
| `covered_shards` | Shards this cycle's fires **set out** to cover. Unchanged: the health gate judges a cycle's expected shards against it. |
| `completed_shards` | Shards whose own run recorded `shard_progress.complete: true`. This is the set the counter counts. |
| `shards_completed` | `completed_shards.length`, so a reader does not count it. |
| `shards_remaining` | `total_shards_in_cycle - completed_shards.length`. |
| `cycle_closed_incomplete` | Set on the row that **opened** the next cycle when the one before it closed with shards that never finished. The counter resets per cycle; this is the trace of a cycle that did not get there. |

A row written before the field existed carries no `shard_progress`, and an absent record counts as nothing rather
than as a completion. A start row carries no `shardComplete` either: nothing has finished yet, which is a
different statement from "it finished and did not complete".

The read behind it is `readCycleProgress` (`src/lib/observability/sourceHealth.ts`): one small page of recent
rows, the newest row of this lane's cycle scheme as the anchor, then walked back while the cycle id matches, so
the previous cycle's completions can never be counted into this one.

## What would make this measurable without reading logs

A `sources_with_write` field beside `sources_with_rows` in `coverage.shard_progress`, computed the same way the
log lines are counted (`summary.sources.filter((row) => (row.written || 0) > 0).length`). Then a visit's
write-share is a database read, and the field that means fetched>0 has a neighbour that means written>0 instead
of being mistaken for it. Proposed, not built.
