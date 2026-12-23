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

Every count carries its mode, because two of them are not comparable. The scheduled dry run is sharded (`--scheduled --total-shards 12`), so `isFullRunForExpiry` is false and it counts with `skip_unseen = true`, which omits the `last_seen_at < cutoff` clause entirely; a full-run count uses `skip_unseen = false`. On 23 Dec 2026 at 05:44:16.427Z the same instant gave **439,836** candidates with the clause and **373,276** without it, a difference of 66,560 rows. Comparing a dry-run total to a full-run baseline and reading the difference as progress is the mistake this paragraph exists to prevent.

So compare a dry run as a **rate and a cohort**, not as equality with one stored number:

- the candidate total should move by roughly the daily expiry/admit rate, not jump by tens of thousands;
- the purgeable total should move in steps, not smoothly;
- any **rise** in what a run would expire that is larger than the daily cohort is a stop: turn `INGEST_BOARD_SEEN` off and say so.

## What limits the drain, and what does not

The expiry read is one call of `job_expiry_candidates` with `p_limit = 10_000`. Until `20261223d` it was ordered `(posted_at asc nulls last, id asc)`; it is now ordered `(last_seen_at asc nulls first, id asc)`. The function has no cursor parameter, and `readExpiryCandidates`, which pages properly with a keyset cursor, runs only on the fallback query path, when the function is missing. Its cursor is also in memory (`cleanup.ts`), so every run starts at the head.

A run's progress is not how many rows it reads, it is how many rows leave the candidate set. Measured on 23 Dec 2026 (mode: full-run predicate, `skip_unseen = false`): the run read **1,000** candidate rows in one page and reported "reached the end of the set", while the same run counted **370,361** candidates. Those two lines cannot both be right about the set: 1,000 read and 369,361 left is not the end of anything. The client infers the end of the set from a short page (`reachedEnd: rows.length < plan.limit`), so a response capped below `p_limit` reads as "the set ended". 1,000 is the cap; the set is not 1,000 rows. **Resolved, 23 Dec**: the cap is the API, not the function. A direct SQL call of `job_expiry_candidates(<window>, 2000)` returned 2,000 rows while the same call through PostgREST returned 1,000; the project's PostgREST config sets `max_rows = 1000` and applies it to setof-returning RPCs, and no `db_max_rows` or `pgrst.*` exists in `pg_settings`, `pg_db_role_setstat` or any role's `rolconfig`, so nothing in the database can move it. `API_MAX_ROWS_PER_RESPONSE` names it in `scripts/cleanup.ts`, `reachedEnd` is computed against `min(p_limit, cap)`, and a run now says "read 1,000 of at most 1,000 and did NOT reach the end of the set" instead of claiming the set ended. Paging the RPC, ten calls of 1,000, would recover the 10,000-row budget and is not built; raising `max_rows` is not an option, because it changes the shape of every other paged read in the project.

Of those 1,000, **61** would expire: 6.1% of the head. The head was the oldest-`posted_at` rows, and those are the live evergreen board postings the guards preserve, so the head could not clear: it advanced by 61 rows per run, 7,210 runs, about 19.7 years at one live run a day, to examine a corpus of 439,839.

Three consequences, and the first is the one that misleads:

- A candidate is not a death. 61 of 1,000 is a sample of the head, and the head was the least representative part of the corpus.
- Rows past the first 1,000 were never read by anything, so nothing had measured whether they were alive.
- Rows with a null `posted_at` sorted last and were unreachable while dated candidates existed.

The schedule does not drain anything either. The daily fire at 21:41 UTC can only land in the dry-run job, because the live job requires a `workflow_dispatch` with `mode=live` and the typed phrase. A scheduled live drain is zero by construction, and every live run so far has been a manual dispatch.

## What the guards rest on

Three guards stand between a candidate and a deactivation, and each is right to:

1. `job_board_seen` not read in the last 7 days, inside the function. Inert until the board-seen write path ships: the table is empty, so it excludes nothing.
2. A board read that was not a complete one does not expire a row on the unseen rule. The row falls through to the max-age rule instead, so an unreadable board drains rather than living forever.
3. An ATS row seen in the last 7 days is not expired on `expires_at` or on the 45-day rule.

How much guard 3 actually holds, measured over the whole candidate set on 23 Dec 2026 at 05:45Z (**439,839** rows, mode: full-run predicate):

| cell | rows | share |
| --- | --- | --- |
| ats, seen in 7 days | 341,704 | 77.69% |
| ats, stale | 67,241 | 15.29% |
| direct, stale | 27,047 | 6.15% |
| direct, seen in 7 days | 3,847 | 0.87% |
| never seen | 0 | 0 |

340,923 of the ats-seen rows are more than 45 days past `posted_at`. `past_expires_at` sums to 2,064 across every cell, so the `expires_at` rule contributes almost nothing: the work is 362,357 rows on the 45-day rule and 94,288 on the unseen rule.

So guard 3 holds 77.69% of the corpus, and it is right to. The 21.43% that is stale should expire, and until `20261223d` it was reachable in principle and never reached in practice, because the order put the preserved rows in front of it.

Guard 3 is only as good as what writes `last_seen_at`. `touchUnchangedLastSeen` (`ingest.ts:2513-2546`) bumps it only for rows the source's fetch actually returned, forward-only, carrying the fetch instant, so "seen in 7 days" does mean "the source listed it".

One consequence of that statement is not obvious and belongs here. The same update also rewrites `expires_at` to `expiresAtForFetch(touchedAt)`, so one touch disables two of the three expiry rules at once, and the employer's stated expiry is overwritten by our fetch time. That is defensible, a fresh listing being better evidence than a stored date, but it means the corpus's size is governed entirely by whether boards keep listing a row, and the `expires_at` rule only ever applies to rows nobody has fetched since.

## Decision: order the expiry read by `last_seen_at` (`20261223d`)

Built, and this section is the reason. A bounded read can only reach what is at the head, and the head was the oldest postings, which are the rows the guards preserve. Ordering by `(last_seen_at asc nulls first, id asc)` puts the least-recently-seen rows first, and those are the rows the guards do not preserve, so a run spends its budget where rows can leave the set.

The caveat this decision had to answer was whether `last_seen_at` has spread enough for the reorder to mean anything. It has: 94,288 rows (21.43%) sit outside the 7-day window, so the head is now a stale head, not a fresh one.

What changed, and nothing else: the function's `ORDER BY` (a new migration, `create or replace`, same signature and predicate), the client's `expirySelect`, and the keyset cursor's key, which is now `last_seen_at`. Nulls sort first, so a row that has never been seen is at the head, and the cursor continues the null head on `id` alone rather than re-admitting it on every later page.

What it does not do:

- It does not raise `MAX_EXPIRY_ROWS_PER_RUN`. With the 1,000-row cap above, a run now reads 1,000 stale rows instead of 1,000 evergreen ones. That is 94,288 stale rows in about 95 runs rather than 7,210 runs to reach them.
- It does not skip a row whose reason later clears. There is still no cursor across runs, so every run starts at the head, and a row that stops being seen ages forward into the head on its own.
- It does not lose the null-`posted_at` tail. `posted_at` is no longer what the order is made of, so a row with no `posted_at` is ordered by its `last_seen_at` like any other.

The cell is `src/lib/__tests__/cleanupExpiryOrder.test.ts`. It runs the two function bodies from the migrations against PGlite, asserts the OLD order first as a control (`20261223a`: the oldest posting first, the null-`posted_at` row last), then the new one (`20261223d`: least-recently-seen first, the oldest posting last), then a bounded read of two rows landing entirely on rows outside the unseen window, then a preserved row returning to the head after its `last_seen_at` goes stale. Reverting the `ORDER BY` in `20261223d` turns three of its cells red with the old sequence in the failure message.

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

- **Bulk on**: `write_ms` per written job falls from the measured ~449 ms toward the 100 ms target. If it does not fall, the call is not the bottleneck and the number says so.
- **Board-seen on**: `write_ms` on the `written=0` sources falls to about the cost of one board row. If those sources still spend hundreds of ms, something is still stamping.

One fire is enough for a direction; a day of fires is enough for a number. Neither is a reason to turn the next flag on early: the order is bulk, measure, then board-seen, and the reverse order is the one that can expire live jobs.

## The hoist: not yet determined

`jobs_apply_updates` was rewritten on 23 Dec 2026 to resolve the writable-column set once per call instead of once per
row (migration `20261223b_jobs_apply_updates_hoist_writable_columns.sql`, applied 05:09:5xZ). The projection was a 17 to
20 percent cut in per-call time. Two measurement windows later, the answer is **not yet determined**.

| window | calls | total ms | ms/call |
| --- | --- | --- | --- |
| before, fire window (the comparison the projection was made against) | 415 | 59,280.1 | 142.84 |
| before, every call the statement had made | 979 | 148,172.8 | 151.35 |
| after, window 1 (05:09:55Z to 06:02:23Z) | 105 | 15,799.4 | 150.470 |
| after, window 2 (06:02:23Z to 06:32:41Z) | 209 | 17,167.7 | 82.142 |
| either body, all calls at the last read | 1,293 | 181,139.9 | 140.093 |

Window 2 is 60.698 ms/call better than the 142.84 figure, -42.49 percent. Window 1 is 7.630 ms/call worse, +5.34
percent. The two post-change windows are 45 percent apart from each other, so neither is a result: one window that
says no saving and one that says a large one is no answer, and neither should be quoted as one.

They are **confounded rather than merely noisy**: the windows were measured under different concurrency. Window 1 ran
while one ingest shard row was open; window 2 spanned the start of a second cycle, so at least part of it ran with two
open shard rows in different cycles. `pg_stat_statements` reports `rows` equal to `calls` in both windows (105/105,
209/209), so the row composition did not change in a way that would explain a 45 percent swing; concurrency is the
candidate that is left, and it is not proven.

**Do not describe this change as a performance improvement, and do not describe it as having failed.** The number that
would settle it is a window measured with the same concurrency as the baseline, and nobody has taken one.

It is kept regardless, for a reason that is not milliseconds: resolving the writable-column set once per call is the
correct shape for the statement, and the per-row `information_schema.columns` read it removes was also the thing that
kept the table's grant posture invisible during the 23 Dec audit.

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
- the fire's Σ`write_ms` / Σ`written` is not lower than the pre-flag fire's same figure - a new write path with no
  measured gain is not worth its risk;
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
