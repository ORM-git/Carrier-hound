# Job write change: rollout

**Status**: code merged with both flags off. Nothing here runs until a flag is set.
**Change**: one "seen" row per board (`INGEST_BOARD_SEEN`) and bulk job updates (`INGEST_BULK_UPDATES`).
**SQL**: `docs/proposed/20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql` — applied on production on 22 Dec 2026, 22:22 IST.

## The order, and why it is this order

1. **SQL applied.** Done 22:22. Objects: `job_board_seen`, `record_job_boards_seen`, `job_expiry_candidates`, `jobs_apply_updates`, trigger `jobs_stamp_last_seen_on_close`.
2. **Code merged with both flags off.** The code reads the flags as exactly `'true'`, so an absent repository variable is off.
3. **One cleanup dry run, compared to the baseline.** Before any flag goes on. This run proves the new cleanup path works on an empty `job_board_seen`, where its answer must equal the old predicate's.
4. **`INGEST_BULK_UPDATES=true`.** Measure `write_ms` per written job over a day.
5. **`INGEST_BOARD_SEEN=true`.** Measure `write_ms` on boards with `written=0`.
6. **A cleanup dry run each day for 8 days**, each compared to the baseline.

Step 5 must never come before step 3. The old cleanup reads per-job stamps; once board-seen is on, an unchanged job's stamp stops moving, so a cleanup that does not know about the board row would expire live postings.

## The baseline, and how to compare against it

Measured at apply time: **439,322** expiry candidates (the old predicate) and **439,360** through `job_expiry_candidates` on an empty `job_board_seen`; **22,618** purgeable.

Those two candidate numbers are not equal because both sides count against `now()`. The purge band moves in cohorts as well: rows cluster on the same `last_seen_at` minute, so 25 or 74 cross the 14-day line together.

So compare a dry run as a **rate and a cohort**, not as equality with one stored number:

- the candidate total should move by roughly the daily expiry/admit rate, not jump by tens of thousands;
- the purgeable total should move in steps, not smoothly;
- any **rise** in what a run would expire that is larger than the daily cohort is a stop: turn `INGEST_BOARD_SEEN` off and say so.

## Measuring, on the first fire after a flag goes on

The number the spec asks for is `write_ms` per written job, and the ingest already prints it per source:

```
📋 [Source Summary] <source> (<type>): fetched=…, written=…, unchanged=…, skipped=…, duplicate_skipped=…, warnings=…, fetch_ms=…, write_ms=…
```

It is not persisted in `ingest_runs` (that row carries counts, not timings), so the measurement is a read of one run's log, not a query:

1. Take **one scheduled fire** after the flag went on, and grep its log for `[Source Summary]`.
2. Sum `write_ms` and `written` across those lines. `write_ms per written job = Σwrite_ms / Σwritten`.
3. For `INGEST_BOARD_SEEN`, the same lines answer the second question directly: the sources with `written=0` are the boards whose work was stamps only, and their `write_ms` is what board-seen should collapse.
4. Compare against the same sum from a fire **before** the flag, taken the same way.

What each step has to show:

- **Bulk on**: `write_ms` per written job falls from the pre-flag baseline toward the 100 ms target. If it does not fall, the call is not the bottleneck and the number says so.
- **Board-seen on**: `write_ms` on the `written=0` sources falls to about the cost of one board row. If those sources still spend hundreds of ms, something is still stamping.

### The baseline to compare against, re-taken 23 Dec 2026

The figure this doc used to carry, ~449 ms per written job, does not reproduce on today's mix: it was below every fire measured. The number bulk is judged against is now the median of the flag-off fires, computed the same way (`Σwrite_ms / Σwritten` over the `[Source Summary]` lines of one fire's log):

| fire (22 Dec, UTC) | written | ms per written job |
| --- | --- | --- |
| 11:17 | 6,400 | 980.3 |
| 13:17 | 6,074 | 968.8 |
| 15:17 | 9,644 | 764.7 |
| 17:17 | 8,115 | 845.9 |
| 17:32 | 6,832 | 1,058.8 |
| 23:00 | 7,404 | 776.8 |

**Median 907 ms per written job across six flag-off fires**, range 764.7 to 1,058.8, pooled 885.6 ms over 44,469 rows. Six fires from one day is a range with a middle, not a law: a fire that lands inside 765-1,059 tells you nothing changed, and one below 765 is the first evidence that the bulk call moved the number. A seventh fire in that window, 21:07, is excluded because the flag was on for it as a trial; its 619.5 ms is not evidence for the bulk path either way, since only 439 of its 8,996 written rows came back from `jobs_apply_updates`.

One fire is enough for a direction; a day of fires is enough for a number. Neither is a reason to turn the next flag on early: the order is bulk, measure, then board-seen, and the reverse order is the one that can expire live jobs.

## Two checks before `INGEST_BOARD_SEEN` goes on

Both are about proving the run that says it is green actually exercised the new path.

1. **The dry run must name the path it read.** The dry-run output carries a line that starts `🧭 [Cleanup] DRY RUN candidate read:` and says either `job_expiry_candidates (the new path: boards read in the last 7 days are excluded)` or `the existing PostgREST predicate (the new path was not used)`. The result object carries the same fact as `expiryReadSource`. A dry run that says "existing PostgREST predicate" after the SQL is applied proves nothing about the new path — check the reason before reading the numbers.
2. **No cleanup run may be in flight across the switch.** An old run finishing after board-seen goes on would read per-job stamps that have stopped moving and expire live rows. Check the runs list for the cleanup workflow and wait out anything queued or running before setting the flag.

## Turning a flag off

Set the repository variable back to `false`. Nothing else has to be undone, and rows already written are correct either
way: the guard refuses a second write of a row that already landed, so a re-run is a no-op.

Turn `INGEST_BULK_UPDATES` off immediately if any of these is true:

- any `[Bulk Updates]` warning appears in the fire's log (the call failed and the chunk went one-by-one);
- `bulk_update_fn=false` in the capabilities line while the variable is `true`;
- the fire's Σ`write_ms` / Σ`written` is not lower than the pre-flag baseline (median 907 ms, range 765-1,059): a fire inside that range is not a gain, and a new write path with no measured gain is not worth its risk;
- any `[Write Error]` line, or the run row's status is `failed`.

And the one that is not a condition but a rule: if anything about the fire looks wrong in a way none of the four names,
turn it off and say so. Those four are the floor, not the ceiling. A flag left on during an unexplained anomaly is a
variable in an experiment nobody is running.

For `INGEST_BOARD_SEEN`, the same rule applies plus the two preconditions above: a dry run that printed the
`🧭 ... job_expiry_candidates` line with a real backlog number, and no cleanup run in flight across the switch.

## Failure behaviour

- `job_expiry_candidates` raising is a **failed stage** and expires nothing. It does not fall back to the old predicate: a candidate set nobody read is not evidence about any job. Only "the function does not exist" (`PGRST202`) falls back, and that is the pre-SQL state.
- A board the ingest could not judge — empty, partial or capped listing, more than half its rows gone, a failed read, a failed expiry, a failed board write — **stamps its jobs exactly as before** and is judged by the old expiry path.
- A failed bulk update call sends its chunk through the one-by-one path. No row is counted twice: the guard (`last_seen_at < the row's stamp`) refuses a second write of a row that already landed.

## Rollback

Turning either flag off is safe at any time while the SQL objects stay in place. Before dropping `job_board_seen`, copy the board times back to the jobs — the rollback block at the end of the SQL file has the statement.
