# Ingest scale-and-health plan: schema (`ingest-scale-plan-v1`)

Offline planner for checklist rows 46, 81 and 82: `scripts/scraper/ingest_scale_plan.py`. It reads the
verified-board proposal waves from `verified_board_pipeline` (#933, `verified-board-pipeline-v1`, exact record
fields) and writes one `ingest_scale_plan.json` to `--out-dir`. It makes no request, sends no alert, and changes no
registry, workflow, cadence or database, and it enables nothing. Fetch-event persistence (row 78) is not here; fetch
events are planner input only.

## Inputs

- **waves:** #933 `wave_NNN.json` files. A record is planned only if it has `contract_version ==
  verified-board-pipeline-v1`, `status == verified`, and a `board_id`, `provider`, `token` and `evidence_hash`.
  Otherwise it goes to `unplanned` with `state: unknown` and a reason (`contract_version_mismatch`, `not_verified`,
  `missing_board_id`, `missing_evidence_hash` or `duplicate_proposal`). A board already in the registry is
  `already_registered`.
- **registry:** `data/ats-company-registry.json` shape (`ats`, `token`). It is read only.
- **health:** `{board_key: {state, last_success_at}}`, using #895's state vocabulary (`completed`, `incomplete`,
  `failed`, `deferred`, ...).
- **fetch events** (one per fetch attempt): `board_key`, `source`, `fetch_started_at`, `page_status` (an int,
  `"timeout"` or `"malformed"`), `complete_board`, `rows_seen`, `rows_valid`, `schema_mapping_version`.
- **arrivals** (job arrivals, a separate metric): `board_key`, `new_jobs`, `reposts`, `duplicates`,
  `latest_posted_at`, `countries`, `occupations`.
- **provider policy:** `{provider: {conditional_get, evidence, cadence?}}`.
- **policy:** `reference_time` (required), `shard_size`, `stale_after_hours` (72), `freshness_lag_hours` (48),
  `duplicate_rate_threshold` (0.3), `expected_countries`, `expected_occupations`, `completed_shards`, and `retry`
  (default: #933 `RETRY_POLICY`).

## Shard plan

- `shards[]`: `shard_id` (`<provider>-<nnn>-<sha10 of its board keys>`), `provider`, `size`, `board_keys`. Boards are
  grouped by provider and sorted by board key, so one provider's host is never split across interleaved shards.
- `entries[]`: `board_key, board_id, provider, token, shard_id, order, reason, health_state, conditional_get,
  cadence, provenance{source_row, source_version, company_name, evidence_hash, proposal_contract_version, wave,
  checked_at}`.
- `remaining_shards`: the shard ids not in `completed_shards`. Shard ids do not change on resume, and an unknown
  completed id is refused.
- `conditional_get`:
  - `{enabled: true, evidence}` only when the fetcher supports it (Greenhouse, Lever, Ashby) **and** the provider
    policy says `conditional_get: true` with evidence.
  - Otherwise `{enabled: false, reason}`.
  - `cadence` is `unchanged` unless the provider policy sets one explicitly.

## Board outcomes (isolated per board, from that board's latest fetch event)

| `outcome` | `state` | retry |
|---|---|---|
| `complete` | completed | no |
| `incomplete` (`partial_board`, `missing_schema_mapping_version` or `invalid_row_counts`) | incomplete | no |
| `not_found_warning` (404) | warning | no |
| `rate_limited` (429) | deferred | yes, 300 s cooldown |
| `timeout` | failed | yes |
| `malformed_payload` | failed | no |
| `server_error` (5xx) | failed | yes |
| `no_fetch_evidence` | unknown | no |

**Cleanup safety:** `cleanup_authorized` is true only for a `complete` board whose provider is not in
`run_ingestion.PARTIAL_COVERAGE_SOURCES` and whose `rows_seen` is greater than 0. Any warning, 404, 429, timeout,
partial board or missing mapping version leaves `cleanup_authorized: false` with a `cleanup_reason`, for that board
only. A job count alone, from arrivals or from a proposal's `sample_job_count`, never makes a board complete.

## Metrics and alerts

- `fetch_metrics` (`boards_with_events`, `boards_complete`, `rows_seen`, `rows_valid`) and `arrival_metrics`
  (`boards_with_arrivals`, `new_jobs`, `reposts`, `duplicates`) are kept apart.
- `alerts[]` have `kind, subject, severity, value, threshold, evidence, sent: false`. The kinds are `source_down`,
  `board_not_found` (warning), `stale`, `duplicate_repost_rate`, `freshness_lag`, `coverage_gap_country` and
  `coverage_gap_occupation`. Nothing is sent; `alerts_sent` is `false`.

## Sample (fixtures in `scripts/scraper/fixtures/ingest_scale_plan`, synthetic)

`wave_001.json` is #933's own CLI output for #933's fixture. With reference time `2026-11-30T12:00Z`:

- **Shards:** `ashby-001-0c6be205bb` (ashby:societedemo) and `greenhouse-001-b5818514ef` (greenhouse:acmerobotics).
  The Greenhouse entry has `conditional_get.enabled: true` because the policy gives evidence; for Ashby the policy
  says `false`.
- **Outcomes:**
  - `greenhouse:acmerobotics`: complete, cleanup authorized.
  - `ashby:societedemo`: incomplete (`partial_board`), no cleanup.
  - `greenhouse:thoughtworks`: 404, warning, no cleanup.
- **Alerts:**
  - `board_not_found` for thoughtworks (warning).
  - `duplicate_repost_rate` 0.3571 for acmerobotics (threshold 0.3).
  - `stale` 126 h for thoughtworks (threshold 72).
- **Metrics:** fetch metrics show 3 boards, 1 complete, 15/15 rows; arrival metrics show 9 new, 4 reposts,
  1 duplicate.
