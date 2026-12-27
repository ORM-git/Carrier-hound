# Stale ingest shard rows: the reaper, and why `open_runs` is not a health signal

## The row that is never closed

`ingest_runs` has no run column and no shard column: **one row is one shard**. A shard that dies - a JS runner that is
killed, a runner that times out, a process that exits between its last write and its close - leaves its row at
`status = 'running'` with `finished_at` null, and nothing in the database ever sweeps it.

The only sweeper is `public.close_stale_ingest_runs`, and its only caller is `scripts/scraper/run_ingestion.py` (line
1297, called at 1405) with `RUN_RECORD_STALE_AFTER_MINUTES = 180`. So the sweep runs when a Python pipeline starts, and
a dead JS row waits for the next Python run - up to six hours - while reading as an open run to everything that looks
at the table.

The cost is not the row. It is that the row becomes the newest "running" shard, so any reader that asks "is an ingest
running" gets a yes for work that stopped hours ago, and the freshness figure derived from it is wrong.

## Why it gets a schedule

Approved 23 Dec 2026: a `pg_cron` job every fifteen minutes calling `close_stale_ingest_runs` with the same
180-minute predicate the Python caller uses, guarded so the migration is a no-op on a database without `pg_cron`, and
unscheduling the dormant job 7 (the 11 Dec one-off `CREATE INDEX CONCURRENTLY`) in the same file. Both writers are
idempotent on the same predicate, so the Python call and the cron job cannot double-stamp a row.

## `open_runs` is not a health signal

Measured 23 Dec 2026, 06:03Z: two rows with `finished_at` null.

| row | coverage cycle_id | started_at |
| --- | --- | --- |
| `ee491bef-48da-4bf2-ac9c-8ad47cbf9b8e` | `50998691425-1` (JS) | 05:22:02.023Z |
| `5a57d080-39e2-4c86-aad4-3463c44136ee` | `51264341734-python` | 06:30:03.058Z |

Different cycles, so this was not one pipeline colliding with itself. `pg_stat_activity` showed zero non-idle sessions
and `pg_locks` zero ungranted locks, so nothing was waiting on anything. The older row reported `covered_shards`
[0..11], `shards_remaining` 0, `companies_processed` 0 and `cycle_completes_at_estimate` equal to its own
`started_at` - a shard that finished its work and was never closed, with an estimate that came out as "the cycle
completes when it starts".

It stays visible as open until the 180-minute reaper reaches it.

**So a count of `finished_at is null` counts work in progress and finished work nobody closed in the same bucket.** A
dashboard or an alert built on it fires on rows that have already done their work, which is exactly the false positive
someone would get while trying to detect two ingests overlapping - the thing this reaper's schedule exists to make
rare. If `open_runs` is ever wired to an alert, it must count rows that are actually working: a heartbeat the writer
touches, or a row younger than the stale threshold together with evidence of a live writer. Not rows that are open.

## What this does not fix

A finished-but-unclosed row still hides its own completion. Closing it late is better than never, but the run's real
finish time is lost, and anything that reads "newest completed run" from the table sees a gap where that run should
have been. That is the same defect the radar's newest-completed query already guards against by excluding `interrupted`
rows; a row closed by the reaper is stamped at reaper time, not at the time the work stopped.
