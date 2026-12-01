# Source-health and missing-shard evaluator (row 46, offline half) — PROPOSED, DRY RUN ONLY

Module: `scripts/scraper/source_health_evaluator.py` (`contractVersion` `source-health-dry-run-v2`, top-level `status` `DRY_RUN_ONLY`).
It evaluates per-source health from supplied **`job_fetch_evidence` rows** (migration 20261201d) or a **#973 stats bundle**,
against a caller clock and a proposed staleness window, then flags #937 shards with zero healthy sources. It writes two
files to `--out-dir`. There is no alert firing, routing or delivery (row 82 metrics and #947 routing are the alert path),
no source disabling, no apply path, network or database client, and no caller in any run path. A health state is never
live source health, a live baseline, an alert, delivery proof, production evidence or approval.

```
python -m scripts.scraper.source_health_evaluator --evidence-rows <job_fetch_evidence.json> --shard-plan <ingest_scale_plan.json> \
  --now 2026-12-01T06:00:00Z --out-dir <dir>
python -m scripts.scraper.source_health_evaluator --stats-bundle <fetch_stats_bundle.json> --shard-plan ... (same flags)
```

Contracts read: `docs/proposed/executable/20261201d_job_fetch_evidence.sql` (columns), #937 `ingest_scale_plan.json`
(`ingest-scale-plan-v1`; only `shards[{shard_id, provider, board_keys}]`), #973 `fetch_stats_bundle.json`
(`fetch-stats-offline-v1`, merged). #970's `PROVIDERS` is imported read-only to classify providers.

## Why not `source_fetch_state`

`source_fetch_state` (`source_key` PK, `etag`, `last_modified`, `job_keys text[]`, `fetched_at`) holds only conditional-GET
validators and the last job keys. It has no completeness verdict, so a `fetched_at` there says nothing about whether the
board was fully read. It is **not read**. A row of that shape fed in as evidence is rejected as malformed (tested).

## Evidence rows: `public.job_fetch_evidence` (20261201d)

One row per board fetch attempt, append-only. Of its columns (`id, version, source, board, pipeline, schema_mapping_version,
started_at, finished_at, pages, reported_total, mapped_jobs, complete, completeness_reason, created_at`), only these are read:

| column | use |
|---|---|
| `source`, `board` | source key `lower(source) + ":" + lower(board)` (#971 identity rule; `board` must be a bare token) |
| `finished_at` | fetch time |
| `complete`, `completeness_reason` | the writer's verdict. A **provider-proven complete** fetch = `complete = true` and `completeness_reason = 'all_pages_ok_total_matches'` |

A row with a read column null or empty, a non-bare `board`, a non-boolean `complete` or an unparseable `finished_at` is
**malformed**: it is counted with its row index and reason, and never matched to a source. `--evidence-rows` takes a list or `{rows: [...]}`.

Per source, the rows reduce to: row count, newest provider-proven complete `finished_at`, whether any row says
`single_response_source`, and the newest row (time and reason, echoed as `latestFetchAt` / `latestReason`). A later
incomplete fetch does not erase an earlier complete one; the window decides. `--stats-bundle` gives the same summary from
#973 (`lastCompleteFetch.finishedAt`, which #973 already restricts to provider-proven fetches).

## Proposed staleness window (PROPOSAL, not policy)

`STALENESS_WINDOW_HOURS = 72`, the same value as #937's `stale_after_hours`. It is a declared constant, echoed in every
bundle. No CLI flag or input file overrides it.

## Per-source state (first match wins)

| state | when |
|---|---|
| `single_response_unverifiable` | provider is Ashby/Lever (#970 `single_response`), or any row says `single_response_source`. Applies with or without rows and at any time, so these are never counted healthy or stale |
| `unknown` | no evidence rows · unsampled or unknown provider (Workable/Recruitee) · newest proven-complete fetch after the caller clock |
| `never_complete` | rows exist but none is provider-proven complete (including `complete = true` with any other reason) |
| `healthy` | age (caller clock − newest proven-complete `finished_at`) ≤ window (72h exactly is healthy) |
| `stale` | age > window |

Each source: `{provider, state, reason, evidenceRows, lastCompleteFetchAt, ageHours, latestFetchAt, latestReason}`. The
sources evaluated are all plan board keys plus every source that appears in the evidence.

## Shard flags

For each plan shard with **zero** healthy members:
- `unverifiable` when every member is `unknown` or `single_response_unverifiable`
- `no_healthy_sources` otherwise (at least one measured `stale` or `never_complete`)

`{shard_id, provider, flag, healthySources: 0, sources: {board_key: state}}`. A shard with any healthy member gets no flag.

## Output 1: `source_health_bundle.json`

```
{contractVersion:"source-health-dry-run-v2", status:"DRY_RUN_ONLY", mode:"dry_run", now,
 evidenceBasis:"fixture-derived; not production evidence",
 liveSourceHealth:false, liveBaseline:false, alert:false, fired:false, routed:false, sent:false,
 deliveryProof:false, approvalEvidence:false, productionEvidence:false,
 window:{stalenessWindowHours:72, status:"PROPOSAL", source:"declared constant"},
 input:{kind:"job_fetch_evidence"|"stats_bundle", table, columnsRead, statsContract,
        notRead:"source_fetch_state (conditional-GET validators and last job keys only)"},
 planContract:"ingest-scale-plan-v1",
 sources:{key: Source}, stateCounts:{healthy, stale, never_complete, unknown, single_response_unverifiable},
 shardFlags:[ShardFlag],
 coverage:{plannedSources, plannedWithEvidence, plannedMissingEvidence, missingEvidenceSources[],
           unplannedEvidenceSources[], evidenceRowsUsed, malformedRows, malformedDetail[]}}
```
Coverage: `plannedWithEvidence + plannedMissingEvidence = plannedSources`. A planned source with no evidence row is `unknown`,
never healthy (Ashby/Lever stay `single_response_unverifiable`).

## Output 2: `source_health_summary.md`

The coverage line, then a state table (with the latest fetch) and the shard-flag list. It is headed DRY_RUN_ONLY and says nothing fired, routed or was sent.

## Sample (`scripts/scraper/fixtures/source_health/`, SYNTHETIC 20261201d rows + plan, `--now 2026-12-01T06:00:00Z`)

Coverage: 10 of 14 planned sources have evidence and 4 have none. 14 rows are used and 2 are malformed (`row 14: board_not_bare_token`,
`row 15: finished_at`). There is 1 unplanned source (`lever:gamma`).

| source | state | reason | latest fetch |
|---|---|---|---|
| ashby:alpha | single_response_unverifiable | single_response_source: completeness unprovable | 2026-12-01T05:00:00Z single_response_source |
| ashby:beta | single_response_unverifiable | single_response_source: completeness unprovable | - |
| greenhouse:edge | healthy | last complete fetch 72.00h ago <= 72h window | 2026-11-28T06:00:00Z all_pages_ok_total_matches |
| greenhouse:fresh | healthy | last complete fetch 6.00h ago <= 72h window | 2026-12-01T05:00:00Z page_error |
| greenhouse:future | unknown | last complete fetch is after the caller clock | 2026-12-02T00:00:00Z all_pages_ok_total_matches |
| greenhouse:inconsistent | never_complete | no provider-proven complete fetch in the evidence | 2026-12-01T01:00:00Z total_mismatch |
| greenhouse:never | never_complete | no provider-proven complete fetch in the evidence | 2026-12-01T00:00:00Z page_rate_limited |
| greenhouse:norow / norow2 | unknown | no_evidence_rows | - |
| greenhouse:old | stale | last complete fetch 102.00h ago > 72h window | 2026-11-27T00:00:00Z all_pages_ok_total_matches |
| greenhouse:old2 | stale | last complete fetch 72.02h ago > 72h window | 2026-11-30T00:00:00Z page_gap |
| lever:gamma | single_response_unverifiable | single_response_source: completeness unprovable | 2026-12-01T05:00:00Z single_response_source |
| smartrecruiters:acme | healthy | last complete fetch 0.50h ago <= 72h window | 2026-12-01T05:30:00Z all_pages_ok_total_matches |
| workable:acme | unknown | unsampled_or_unknown_provider: workable | 2026-12-01T05:00:00Z total_unknown |
| workable:norow | unknown | no_evidence_rows | - |

```json
[{"flag":"unverifiable","healthySources":0,"provider":"ashby","shard_id":"ashby-001-dddddddddd",
  "sources":{"ashby:alpha":"single_response_unverifiable","ashby:beta":"single_response_unverifiable"}},
 {"flag":"no_healthy_sources","healthySources":0,"provider":"greenhouse","shard_id":"greenhouse-002-bbbbbbbbbb",
  "sources":{"greenhouse:inconsistent":"never_complete","greenhouse:never":"never_complete","greenhouse:norow":"unknown","greenhouse:old2":"stale"}},
 {"flag":"unverifiable","healthySources":0,"provider":"greenhouse","shard_id":"greenhouse-003-cccccccccc",
  "sources":{"greenhouse:future":"unknown","greenhouse:norow2":"unknown"}},
 {"flag":"unverifiable","healthySources":0,"provider":"workable","shard_id":"workable-001-eeeeeeeeee",
  "sources":{"workable:acme":"unknown","workable:norow":"unknown"}}]
```

#937's own sample plan (`shard_plan_937_sample.json`) with no evidence flags both of its shards as `unverifiable`.
Applied to #973's sample bundle, it gives greenhouse:acme and smartrecruiters:acme `healthy`, ashby/lever
`single_response_unverifiable`, and workable `unknown`.

## Still open (PROPOSAL)

1. The owner sets the real staleness window, and possibly a window per provider.
2. Live state verification: run this on a real redacted `job_fetch_evidence` export (or real #973 output) and a real plan. Fixture states are not live health.
3. Turning shard flags into alerts goes through row 82's severity step and #947 routing. Delivery stays #943 `alert_delivery`.
