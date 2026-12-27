# Ingest rollout simulator: schema (`ingest-rollout-simulation-v1`)

`scripts/scraper/ingest_rollout_simulator.py` is an offline rehearsal. It replays one proposed registry wave (from
#945) through the #937 shard plan against **supplied** fetch-event and job-arrival fixtures. It then reports what
the board outcomes, the shard and wave gates, the alerts and the rollback review would be.

It runs no ingestion, fetches nothing, writes no registry or workflow, expires or archives nothing, disables no
source, sends no alert and activates nothing. A passing simulation is not proof of live readiness, production
capacity or owner approval. It imports only `run_ingestion.PARTIAL_COVERAGE_SOURCES` from main; #937 and #945 are
read as files and their contract versions are checked by value.

```
python -m scripts.scraper.ingest_rollout_simulator --registry-plan DRY_RUN_ONLY.plan.json \
    --shard-plan ingest_scale_plan.json --fetch-events events.json [--arrivals arrivals.json] --policy policy.json \
    [--approval approval.json] --clock 2026-12-02T12:00:00Z [--wave-id rdw-001-…] \
    [--checkpoint out/DRY_RUN_ONLY.rollout_checkpoint.json] [--max-boards N] --out-dir out/
```

## Inputs (rejected unless the versions are explicit and compatible)

| Input | Requirement |
|---|---|
| registry plan | #945 `DRY_RUN_ONLY.plan.json`. Needs `status: DRY_RUN_ONLY`, `contract_version: registry-dry-run-v1` and `plan_fingerprint`. Any other status is rejected. The selected wave must have cap 200 if it is first and 1000 otherwise, with at most that many keys. |
| shard plan | #937 `ingest_scale_plan.json`. Needs `contract_version: ingest-scale-plan-v1`, `alerts_sent: false` and `enabled: false`. |
| fetch events | One per fetch attempt (#937 shape): `board_key, source, fetch_started_at, page_status` (an int, `"timeout"` or `"malformed"`), `complete_board, rows_seen, rows_valid, schema_mapping_version`. |
| arrivals (optional) | A separate metric: `board_key, new_jobs, reposts, duplicates, latest_posted_at, countries, occupations`. |
| policy | `status: DRY_RUN_ONLY`, `contract_version: ingest-rollout-policy-v1`. **Every threshold is required; nothing is defaulted:** `stale_after_hours, freshness_lag_hours, duplicate_repost_rate_max, expected_countries, expected_occupations, source_down_max_failed_per_shard, pause_max_warning_ratio, rollback_max_failed_ratio, alert_targets{critical,warning,info → target type}, partial_coverage_providers`. |
| approval (fixture) | `ingest-rollout-approval-v1` (see below) |
| clock | Supplied by the caller. The wall clock is never read. Events after the clock are listed in `ignored_events` and not used. |

## Replay

Boards are replayed in shard-id order, then in the order each shard lists them. A board keeps its `board_key`,
`provider`, `token`, `shard_id`, `source_row`, `registry_action` and `evidence_hash` from #945. A board's outcome
uses only its own newest event (at or before the clock), so one bad board never changes another board's outcome.

| `outcome` | Reason |
|---|---|
| `skipped` | in a shard, but not an `add` in this wave (`not_an_add_in_this_wave (registry_action=…)`) |
| `blocked` | `not_in_shard_plan`, `registry_action_is_<x>`, `missing_board_identity`, `no_fetch_evidence` |
| `conflicting` | `source_identity_mismatch` (event `source` ≠ board key), `contradictory_events_at_same_time` |
| `failed` | `timeout`, `malformed_payload`, `server_error_<5xx>`, `http_error_<n>`, `page_status_missing` |
| `warning` | `not_found_404`, `rate_limited_429`, `partial_board`, `missing_schema_mapping_version`, `invalid_row_counts`, `empty_board_not_proof`, `threshold_breach:<kinds>` |
| `pass` | HTTP 200, `complete_board: true`, a schema mapping version, `0 < rows_valid ≤ rows_seen`, and no threshold breach |

**Cleanup safety (absolute):** `cleanup_authorized` is true only for `pass`, and never for a provider in
`partial_coverage_providers ∪ run_ingestion.PARTIAL_COVERAGE_SOURCES`. The caller can add providers to that list
but cannot remove them. Any warning, 404, 429, timeout, malformed payload, partial board or missing mapping version
leaves it false. This matches row 78's rule (`fetch-evidence-v1`) that only provably complete evidence may expire
jobs. The simulator expires nothing: `cleanup_performed` is always false.

**Breaches** are computed per board against the caller's thresholds:
- `stale`: hours since the board's complete fetch, compared with `stale_after_hours`.
- `duplicate_repost_rate`: `(reposts + duplicates) / (new + reposts + duplicates)`, compared with `duplicate_repost_rate_max`.
- `freshness_lag`: hours since `latest_posted_at`, compared with `freshness_lag_hours`.

Coverage gaps are computed per wave: expected countries or occupations with no arrivals.

## Gates

- **Shard:**
  - `rollback_review` when the failed share is at least `rollback_max_failed_ratio`;
  - `pause` when failed boards exceed `source_down_max_failed_per_shard`, or the share of warning, conflicting and
    blocked boards exceeds `pause_max_warning_ratio`;
  - `continue` otherwise.
- **Wave:**
  - `rollback_review` when the wave's failed share is at least `rollback_max_failed_ratio`, or any shard is
    `rollback_review`;
  - `pause` when any shard pauses or any board is blocked;
  - `continue` otherwise.
- `gate` / `wave_gate` become **`blocked`** unless both of these hold:
  - the rollout approval is valid;
  - the #945 plan is `applyable`.

  `gate_if_approved` / `wave_gate_if_approved` always show the computed result, so the owner can review it.

**Approval manifest (`ingest-rollout-approval-v1`).** This contract is tested with fixtures only. It needs
`scope: live_canary_rollout`, `rollout_fingerprint` (a hash of the #945 `plan_fingerprint`, the wave id, the
shard/board schedule and the policy), `approved_by`, `approval_ref`, and `approved_at ≤ clock ≤ expires_at`. A missing,
expired, mismatched or incomplete manifest is `blocked`. Extra keys are listed in `ignored_fields` and never count.
Examples are job counts, a registry plan, a preflight doc and `fixture_passed`.

## Outputs (`--out-dir`; refused under `data/` or `.github/`)

| File | Contents |
|---|---|
| `DRY_RUN_ONLY.rollout_simulation.json` | `status, contract_version, clock, complete, versions, registry_plan_fingerprint, rollout_fingerprint, wave{wave_id, number, cap, count}, approval, registry_plan_applyable, boards[], shards[], wave_gate, wave_gate_if_approved, summary` |
| `DRY_RUN_ONLY.rollout_alerts.json` | `{status, contract_version, sent: false, alerts[]}` |
| `DRY_RUN_ONLY.rollout_rollback_review.json` | `{status, contract_version, registry_plan_fingerprint, scope: rows_added_by_input_registry_dry_run_plan_only, command: null, note, rows[]}` |
| `DRY_RUN_ONLY.rollout_checkpoint.json` | `{status, contract_version, input_fingerprint, next_index, total, outcomes}`. `--checkpoint` resumes at `next_index`, and inputs that don't match are refused. |

- **`boards[]` fields:** `board_key, shard_id, provider, token, source_row, evidence_hash, registry_action, in_wave, order, outcome, reason, complete_board, cleanup_authorized, cleanup_reason, fetch{…}, arrival{…, duplicate_repost_rate}, breaches[], evidence{events, ignored_events}, evidence_hash_events`.
- **`summary` fields:**
  - `counts` by outcome and `cleanup_eligible_boards`;
  - `fetch_metrics` (`boards_with_events, boards_complete, rows_seen, rows_valid`), kept separate from `arrival_metrics` (`boards_with_arrivals, new_jobs, reposts, duplicates`);
  - `threshold_breaches`, `skipped_gates` and `owner_actions_required`;
  - `alerts_sent: false`, `cleanup_performed: false` and `live_readiness_claim: false`.
- **Alert record:** `alert_id` (`ra-<sha12>`), `kind, severity, reason, source_identity{board_key, provider, token, shard_id, source_row}, evidence_hash` (#945), `event_evidence_hash, value, threshold, would_notify{target_type}` and `sent: false`. There is no URL, webhook or send action. Kinds are `source_down` (critical), `board_not_found`, `rate_limited`, `incomplete_board`, `conflicting_evidence`, `stale`, `duplicate_repost_rate`, `freshness_lag` (warning), and `coverage_gap_country` / `coverage_gap_occupation` (info).
- **Rollback row:** `id, ats, token, source_row, evidence_hash, shard_id, board_outcome, board_reason, review`. `review` is `review_removal` for failed or conflicting boards, or for every row when the wave would be `rollback_review`; otherwise it is `keep_pending_owner_review`. Only #945 `add` rows of this wave are listed, and no command is generated.

## Sample (`scripts/fixtures/ingest_rollout_simulator`, synthetic; clock `2026-12-02T12:00:00Z`)

| order | shard | board | outcome | reason | cleanup |
|---|---|---|---|---|---|
| 0 | ashby-001 | ashby:echo | pass | complete_board | eligible |
| 1 | ashby-001 | ashby:foxtrot | failed | timeout | no |
| 2 | ashby-001 | ashby:golf | conflicting | source_identity_mismatch | no |
| 3 | ashby-001 | ashby:moebel ("Größe Möbel GmbH") | warning | missing_schema_mapping_version | no |
| 4 | greenhouse-001 | greenhouse:acmerobotics | warning | threshold_breach:duplicate_repost_rate (0.4 > 0.3; a later 500 event is ignored because it is after the clock) | no |
| 5 | greenhouse-001 | greenhouse:boltlabs | warning | not_found_404 | no |
| 6 | greenhouse-001 | greenhouse:cobalt | warning | threshold_breach:freshness_lag (108 h > 48) | no |
| 7 | greenhouse-001 | greenhouse:delta | warning | partial_board | no |
| 8 | greenhouse-001 | greenhouse:existingco | skipped | registry_action=skip | no |
| 9 | lever-001 | lever:hotel | warning | rate_limited_429 | no |
| 10 | — | lever:india | blocked | not_in_shard_plan | no |

- **Shard gates if approved:** ashby `pause` (1 failed > 0; warnings 2/4 > 0.25), greenhouse `pause` (4/4), lever `pause`.
- **Wave:** `wave_gate: blocked` (approval fingerprint mismatch; the #945 plan is not applyable), with `wave_gate_if_approved: pause`.
- **Metrics:** fetch metrics 8 boards with events, 3 complete, 77/77 rows. Arrival metrics 3 boards, 23 new, 3 reposts, 1 duplicate.
- **Alerts (10, none sent):**
  - `source_down` foxtrot (critical → `owner_pager`)
  - `conflicting_evidence` golf
  - `incomplete_board` moebel and delta
  - `duplicate_repost_rate` acmerobotics (0.4)
  - `board_not_found` boltlabs
  - `freshness_lag` cobalt (108.0)
  - `rate_limited` hotel
  - `coverage_gap_country` US
  - `coverage_gap_occupation` design (info → `weekly_report`)
- **Rollback review:** the 10 wave adds. foxtrot and golf are `review_removal`; the rest are `keep_pending_owner_review`. `greenhouse:existingco` (a registry skip) is not in scope.

```json
{"alert_id": "ra-…", "kind": "source_down", "severity": "critical", "reason": "timeout",
 "source_identity": {"board_key": "ashby:foxtrot", "provider": "ashby", "token": "foxtrot", "shard_id": "ashby-001-aaaaaaaaaa", "source_row": 7},
 "evidence_hash": "a8986721…", "event_evidence_hash": "…", "value": null, "threshold": null,
 "would_notify": {"target_type": "owner_pager"}, "sent": false}
```

**End-to-end check, out of tree and not committed:** on a temporary merge of #939's head and #945, we ran this chain:
#933 CLI on its fixture → #937 shard plan → #945 plan against the real `data/ats-company-registry.json` (read only)
→ this simulator with #937's fixture events. Board keys lined up across all inputs. Results:
- `ashby:societedemo`: warning, partial_board.
- `greenhouse:acmerobotics`: warning, duplicate_repost_rate.
- Wave gate `blocked`, with `pause` if approved.

## Not done here

Running a live canary, any fetch, cleanup, expiry or archive, disabling a source, sending an alert, writing the
registry, changing a workflow, or a production rollback command. Those remain owner actions after #943's gates.
