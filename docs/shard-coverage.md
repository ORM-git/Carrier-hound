# Shard coverage (86-TASK 7, offline, not wired)

- **Code:** `scripts/analysis/shard_coverage.py`.
- **Tests:** `scripts/scraper/test_shard_coverage.py`, run by CI's existing pytest step. The fixtures are built inline and are synthetic.
- **Clock:** `now` is always injected (`--now`). A test greps the module to confirm it never reads the wall clock.

## Question it answers
Did every shard of the scheduled ingest run recently, and did it cover the boards it was meant to?

This is **per shard / per board, against the schedule**. #895 is **per source** freshness from the jobs table (`last_seen_at`), and nothing in this tool repeats it. A shard that never runs makes ~99 boards go silent at once. #895 would see that as 99 separate stale sources; this tool names the single shard that failed.

## Expected: read-only, from repo files, mirroring `scripts/ingest.ts --scheduled`
- **Shard count:** `--total-shards N` in `.github/workflows/ingest.yml`. It is read, never modified, and must be a single value.
- **Boards:** `scripts/config/companies-scheduled.json`, enabled boards only. They are stably sorted ATS first, using `ATS_TYPES` parsed from `ingest.ts`. Board *i* then goes to shard *i % N*.
- **On main `22051f9d`:** 1,190 enabled boards over 12 shards (shards 0–1 have 100 boards, the others 99). A test checks that the real plan is complete, has no duplicates, and is balanced to within 1.
  - **Drift noticed:** the workflow's `mode` input description still says "438 validated boards". The partition itself is unaffected.

## Fetched: evidence input
`ingest_runs` rows as `scripts/ingest.ts` writes them: `{finished_at, coverage: {cycle_id, shard_id, expected_shards}, per_source_counts: {<source id>: inserted+updated, ..., coverage}}`. The tool reads `coverage` from either the column or the copy inside `per_source_counts`.

The tool skips these runs and lists each under `skipped` with a reason:
- runs that finished after `now`;
- seed runs, whose `expected_shards` differs from the plan;
- runs with no shard label.

## Output per shard

| status | rule |
|---|---|
| `present` | the latest run finished within `stale_after_hours` of `now`. The default is 8 h, which tolerates one missed 4-hourly cycle. This is a proposal value, not owner-approved. |
| `stale` | the latest run is older than that |
| `missing` | no run for this shard |

**Evidence** (numbers only): `boards_expected`, `runs_seen`, `boards_seen` (the expected boards present in the latest run's counts), `jobs_written` and `age_hours`. `missing_boards` lists up to 20 board ids, for both present and missing shards.

## How it would plug into the row-82 alerts (#1075). Not built.
#1075's `alerts_sources.py` emits `{type, source, evidence, threshold}` records with numeric-only evidence inside an `OFFLINE_ONLY` envelope. Shard results map onto that directly:

| shard status | alert record |
|---|---|
| `missing` | `{"type": "shard_missing", "source": "shard:<n>", "evidence": {"boards_expected": …, "runs_seen": 0}, "threshold": {"stale_after_hours": 8}}` |
| `stale` | `{"type": "shard_stale", "source": "shard:<n>", "evidence": {…, "age_hours": …}, "threshold": {…}}` |
| `present` with `boards_seen / boards_expected` below a ratio | `coverage_drop` with `source: "shard:<n>"` and `missing_boards`, the same shape #1075 already uses per provider |

Wiring it would take three steps:
1. Add the two types to #1075's type list.
2. Call `shard_coverage.evaluate(load_plan(), runs, now)` next to the other evaluators, using the same `now`.
3. Feed both tools the same `ingest_runs` export.

None of that is done here: no wiring, no schedule, no notifications, no SQL. Reading `ingest_runs` from production is an owner step.
