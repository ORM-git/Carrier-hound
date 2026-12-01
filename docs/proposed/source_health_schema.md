# Source-health and missing-shard evaluator (row 46, offline half) — PROPOSED, DRY RUN ONLY

Module: `scripts/scraper/source_health_evaluator.py` (`contractVersion` `source-health-dry-run-v1`, top-level `status` `DRY_RUN_ONLY`).
It evaluates supplied `source_fetch_state`-shaped rows (or a #973 stats bundle) against a caller clock and a proposed
staleness window, then flags #937 shards with zero healthy sources. It writes two files to `--out-dir`. There is no alert
firing, routing or delivery (row 82 metrics and #947 routing are the alert path), no source disabling, no apply path,
network or database client, and no caller in any run path. A health state is never live source health, a live baseline,
an alert, delivery proof, production evidence or approval.

```
python -m scripts.scraper.source_health_evaluator --state-rows <rows.json> --shard-plan <ingest_scale_plan.json> \
  --now 2026-12-01T06:00:00Z --out-dir <dir>
python -m scripts.scraper.source_health_evaluator --stats-bundle <fetch_stats_bundle.json> --shard-plan ... (same flags)
```

Contracts read: #937 `ingest_scale_plan.json` (`ingest-scale-plan-v1`, merged; only `shards[{shard_id, provider, board_keys}]`)
and #973 `fetch_stats_bundle.json` (`fetch-stats-offline-v1`, merged as `58c73740`). #970's `PROVIDERS` is imported
read-only to classify providers.

## State-row shape: ASSUMED

**The `source_fetch_state` migration text was not in any reachable ref** (not on main, in any fetched branch, in
`git log -S`, or in #970's pinned shapes). So the evaluator reads only these columns, by assumed name. Every other
column (for example ETag or Last-Modified validators) is ignored:

| column | meaning |
|---|---|
| `source_id` | `<provider>:<token>`, matched lowercased (#971's identity rule) |
| `last_complete_fetch_at` | ISO timestamp of the last complete fetch, or null |
| `last_completeness_reason` | optional: completeness reason of that fetch |

`--state-rows` takes a list or `{rows: [...]}`. `--stats-bundle` converts each #973 source to this shape:
`last_complete_fetch_at` = `lastCompleteFetch.finishedAt`, which #973 already restricts to provider-proven fetches.
**The owner must confirm or re-map these names against the applied migration.**

## Proposed staleness window (PROPOSAL, not policy)

`STALENESS_WINDOW_HOURS = 72`, the same value as #937's `stale_after_hours`. It is a declared constant that is echoed in
every bundle. No CLI flag or input file overrides it.

## Per-source state (first match wins)

| state | when |
|---|---|
| `single_response_unverifiable` | provider is Ashby/Lever (#970 `single_response`), or the row's reason is `single_response_source`. This applies with or without a row and whatever the timestamp, so these sources are never counted healthy or stale |
| `unknown` | no state row; unsampled or unknown provider (Workable/Recruitee); unparseable timestamp; timestamp after the caller clock; two or more rows for one source |
| `never_complete` | a row with `last_complete_fetch_at` null |
| `healthy` | age (caller clock − last complete fetch) ≤ window (72h exactly is healthy) |
| `stale` | age > window |

Each source: `{provider, state, reason, hasStateRow, lastCompleteFetchAt, ageHours}`. The sources evaluated are all plan
board keys plus all rows with a usable `source_id`.

## Shard flags

For each plan shard with **zero** healthy members:
- `unverifiable` when every member is `unknown` or `single_response_unverifiable`
- `no_healthy_sources` otherwise (at least one measured `stale` or `never_complete`)

`{shard_id, provider, flag, healthySources: 0, sources: {board_key: state}}`. A shard with any healthy member gets no flag.

## Output 1: `source_health_bundle.json`

```
{contractVersion:"source-health-dry-run-v1", status:"DRY_RUN_ONLY", mode:"dry_run", now,
 evidenceBasis:"fixture-derived; not production evidence",
 liveSourceHealth:false, liveBaseline:false, alert:false, fired:false, routed:false, sent:false,
 deliveryProof:false, approvalEvidence:false, productionEvidence:false,
 window:{stalenessWindowHours:72, status:"PROPOSAL", source:"declared constant"},
 stateColumnsAssumed:{source_id, last_complete_fetch_at, last_completeness_reason}, planContract:"ingest-scale-plan-v1",
 sources:{key: Source}, stateCounts:{healthy, stale, never_complete, unknown, single_response_unverifiable},
 shardFlags:[ShardFlag],
 coverage:{plannedSources, plannedWithUsableRow, plannedMissingRow, plannedUnusableRow, missingRowSources[],
           unplannedRowSources[], malformedRows, duplicateRowSources[], stateRowsSupplied}}
```
Coverage counts planned sources only: usable + missing + unusable (duplicate rows) = planned. A malformed row (no
`<provider>:<token>` source_id) is counted, never matched. Rows for sources outside the plan are listed and evaluated.

## Output 2: `source_health_summary.md`

The coverage line, then a state table and the shard-flag list. It is headed DRY_RUN_ONLY and says nothing fired, routed or was sent.

## Sample (`scripts/scraper/fixtures/source_health/`, SYNTHETIC rows + plan, `--now 2026-12-01T06:00:00Z`)

Coverage: 9 of 13 planned sources have a usable state row, 3 have no row, 1 has duplicate rows. There is 1 malformed row and 1 unplanned row (`lever:gamma`).

| source | state | reason |
|---|---|---|
| ashby:alpha | single_response_unverifiable | single_response_source: completeness unprovable |
| ashby:beta | single_response_unverifiable | single_response_source: completeness unprovable |
| greenhouse:dup | unknown | duplicate_state_rows |
| greenhouse:edge | healthy | last complete fetch 72.00h ago <= 72h window |
| greenhouse:fresh | healthy | last complete fetch 6.00h ago <= 72h window |
| greenhouse:future | unknown | last complete fetch is after the caller clock |
| greenhouse:never | never_complete | no complete fetch recorded |
| greenhouse:norow | unknown | no_state_row |
| greenhouse:old | stale | last complete fetch 102.00h ago > 72h window |
| greenhouse:old2 | stale | last complete fetch 72.02h ago > 72h window |
| lever:gamma | single_response_unverifiable | single_response_source: completeness unprovable |
| smartrecruiters:acme | healthy | last complete fetch 0.50h ago <= 72h window |
| workable:acme | unknown | unsampled_or_unknown_provider: workable |
| workable:norow | unknown | no_state_row |

```json
[{"flag":"unverifiable","healthySources":0,"provider":"ashby","shard_id":"ashby-001-dddddddddd",
  "sources":{"ashby:alpha":"single_response_unverifiable","ashby:beta":"single_response_unverifiable"}},
 {"flag":"no_healthy_sources","healthySources":0,"provider":"greenhouse","shard_id":"greenhouse-002-bbbbbbbbbb",
  "sources":{"greenhouse:never":"never_complete","greenhouse:norow":"unknown","greenhouse:old2":"stale"}},
 {"flag":"unverifiable","healthySources":0,"provider":"greenhouse","shard_id":"greenhouse-003-cccccccccc",
  "sources":{"greenhouse:dup":"unknown","greenhouse:future":"unknown"}},
 {"flag":"unverifiable","healthySources":0,"provider":"workable","shard_id":"workable-001-eeeeeeeeee",
  "sources":{"workable:acme":"unknown","workable:norow":"unknown"}}]
```

#937's own sample plan (`shard_plan_937_sample.json`) with no state rows flags both of its shards as `unverifiable`.
Applied to #973's sample bundle, it gives greenhouse:acme and smartrecruiters:acme `healthy`, ashby/lever
`single_response_unverifiable`, and workable `unknown`.

## Still open (PROPOSAL)

1. Confirm the `source_fetch_state` column names (or supply the migration text) and re-map `STATE_COLUMNS` if they differ.
2. The owner sets the real staleness window, and possibly a window per provider.
3. Live state verification: run this on a real redacted `source_fetch_state` export and a real plan. Fixture states are not live health.
4. Turning shard flags into alerts goes through row 82's severity step and #947 routing. Delivery stays #943 `alert_delivery`.
