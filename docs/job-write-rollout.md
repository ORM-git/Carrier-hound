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

## Two checks before `INGEST_BOARD_SEEN` goes on

Both are about proving the run that says it is green actually exercised the new path.

1. **The dry run must name the path it read.** The dry-run output carries a line that starts `🧭 [Cleanup] DRY RUN candidate read:` and says either `job_expiry_candidates (the new path: boards read in the last 7 days are excluded)` or `the existing PostgREST predicate (the new path was not used)`. The result object carries the same fact as `expiryReadSource`. A dry run that says "existing PostgREST predicate" after the SQL is applied proves nothing about the new path — check the reason before reading the numbers.
2. **No cleanup run may be in flight across the switch.** An old run finishing after board-seen goes on would read per-job stamps that have stopped moving and expire live rows. Check the runs list for the cleanup workflow and wait out anything queued or running before setting the flag.

## Failure behaviour

- `job_expiry_candidates` raising is a **failed stage** and expires nothing. It does not fall back to the old predicate: a candidate set nobody read is not evidence about any job. Only "the function does not exist" (`PGRST202`) falls back, and that is the pre-SQL state.
- A board the ingest could not judge — empty, partial or capped listing, more than half its rows gone, a failed read, a failed expiry, a failed board write — **stamps its jobs exactly as before** and is judged by the old expiry path.
- A failed bulk update call sends its chunk through the one-by-one path. No row is counted twice: the guard (`last_seen_at < the row's stamp`) refuses a second write of a row that already landed.

## Rollback

Turning either flag off is safe at any time while the SQL objects stay in place. Before dropping `job_board_seen`, copy the board times back to the jobs — the rollback block at the end of the SQL file has the statement.
