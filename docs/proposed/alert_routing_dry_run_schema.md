# Source-health alert routing dry run: schema (`alert-routing-dry-run-v1`)

`scripts/scraper/alert_routing_dry_run.py` is an offline router over the alert records produced by #946's rollout
simulator. It decides which alerts *would* notify, which are suppressed (duplicate or cooldown), which are resolved
and which escalate, and it drafts the payload and runbook entry a future owner-approved alert path would carry.

It **sends nothing**. Targets are plain labels such as `ops_channel`: never an email address, a webhook URL, a token
or a secret. It never creates a cleanup, expiry, archive or source-disable action. A payload draft is not a sent or
approved alert. #946 output is read as files and its contract version is checked by value.

Existing alert semantics this follows:
- `scripts/check-source-health.ts` only sets exit codes (1 degraded, 2 unavailable), and states that "alert
  delivery/paging is intentionally outside this script".
- `workflow-failure-alert.yml` opens GitHub issues for failed cron runs.

This router adds routing decisions only. It does not add a delivery path.

```
python -m scripts.scraper.alert_routing_dry_run --simulation DRY_RUN_ONLY.rollout_simulation.json \
    --alerts DRY_RUN_ONLY.rollout_alerts.json --source-health health.json --policy policy.json \
    [--previous-state DRY_RUN_ONLY.alert_state.json] --clock 2026-12-02T12:00:00Z --out-dir out/
```

## Inputs (all versioned; a mismatch stops the run)

| Input | Requirement |
|---|---|
| simulation | #946 `DRY_RUN_ONLY.rollout_simulation.json`: `status: DRY_RUN_ONLY`, `contract_version: ingest-rollout-simulation-v1`. Read for `wave.wave_id` and `rollout_fingerprint`. |
| alerts | #946 `DRY_RUN_ONLY.rollout_alerts.json`: same status and contract, `sent: false`. A record that is not `sent: false` becomes `blocked`. |
| source health | `{status: DRY_RUN_ONLY, contract_version: alert-routing-source-health-v1, reference_time, boards: {board_key: {state, last_success_at}}}`, using #937/#895's state names (`completed`, `failed`, `warning`, ...). |
| previous state | `alert-routing-state-v1` (below). If it is **missing**, `policy.missing_state` decides: `all_new` or `block`. If it is **malformed** (wrong contract or status, bad entry, bad date or count), the run is blocked. |
| policy | `alert-routing-policy-v1` with `status: DRY_RUN_ONLY`. **Every field is required; nothing is defaulted.** |
| clock | Supplied by the caller. The wall clock is never read. |

Policy fields:

```json
{"severity_map": {"critical": "page", "warning": "ticket", "info": "digest"},
 "severity_order": ["digest", "ticket", "page"],
 "targets": {"digest": "weekly_report", "ticket": "ops_channel", "page": "owner_pager"},
 "cooldown_minutes": {"digest": 1440, "ticket": 240, "page": 60},
 "escalation": {"enabled": true, "rules": [{"from": "ticket", "to": "page", "after_notifications": 2, "target": "owner_email"}]},
 "grouping": {"enabled": true, "by": ["wave_id", "shard_id", "kind"]},
 "fingerprint_fields": ["board_key", "kind", "reason"],
 "missing_state": "all_new", "notify_on_ongoing": true, "notify_on_resolve": true}
```

Every target must match `^[a-z][a-z0-9_]{1,40}$`. Anything containing `@`, `://`, `token`, `secret`, `key`,
`password`, `bearer` or `hook` is refused.

## Fingerprint

`sha256({contract_version, routed severity, the caller's fingerprint_fields})`.

- The fields come from the alert's source identity (`board_key`, `provider`, `token`, `shard_id`, `source_row`)
  plus `kind`, and `reason` with its numbers replaced by `#`.
- So `freshness_lag 108.0 > 48` and `freshness_lag 112.0 > 48` are one condition.
- The evidence hashes and `alert_id` are kept on the record but are **not** part of the fingerprint, so a condition
  that persists does not cause a duplicate storm.

## Classification (each record keeps `reason` and all its `evidence`)

| `class` | When |
|---|---|
| `blocked` | the input alert is not `sent: false`, has no kind, or its severity is not in `severity_map`; or a previously open alert is absent now but source health does not confirm recovery (`absent_from_current_alerts_but_resolution_unconfirmed`) |
| `suppressed_duplicate` | a second record with the same fingerprint in this run. Its evidence is appended to the first record. |
| `conflicting` | a fetch-problem kind (`source_down`, `board_not_found`, `rate_limited`, `incomplete_board`, `conflicting_evidence`) while source health, at or after the clock, says the board `completed`. It never opens a state entry. |
| `new` | no open alert with this fingerprint |
| `suppressed_cooldown` | open, and `last_notified_at` is less than `cooldown_minutes[severity]` ago |
| `ongoing` | open, and the cooldown has passed. If `escalation.enabled` and a rule `from == severity` has `notify_count >= after_notifications`, the record becomes `escalated: true` with the rule's `to` severity and `target`. Otherwise it is a reminder only if `notify_on_ongoing`. |
| `resolved` | previously open, absent now, and source health says `completed` (coverage-gap alerts need no board). A `resolution` draft is made only if `notify_on_resolve`. |

## Groups and payload drafts

Notifiable records are bucketed by class, target label and `grouping.by`. If grouping is disabled, each record
stands alone. Each bucket gives one group and one payload draft:

```json
{"group_id": "ag-e353939f3f32", "by": ["wave_id", "shard_id", "kind"],
 "key": ["rdw-001-fixture0001", "greenhouse-001-bbbbbbbbbb", "board_not_found"], "class": "ongoing",
 "fingerprints": ["4ff80ec0…"], "members": [{"fingerprint": "4ff80ec0…", "board_key": "greenhouse:boltlabs",
 "kind": "board_not_found", "evidence": ["<#946 alert record, verbatim>"]}]}
```

```json
{"draft_id": "pd-a529a7a9f763", "contract_version": "alert-routing-dry-run-v1", "status": "DRY_RUN_ONLY",
 "type": "escalation", "target_label": "owner_email", "severity": "page", "group_id": "ag-e353939f3f32",
 "summary": "Ongoing page: board_not_found on 1 board(s) in wave rdw-001-fixture0001",
 "source_identity": [{"board_key": "greenhouse:boltlabs", "provider": "greenhouse", "token": "boltlabs",
                      "shard_id": "greenhouse-001-bbbbbbbbbb", "source_row": 3}],
 "board_keys": ["greenhouse:boltlabs"], "shard_ids": ["greenhouse-001-bbbbbbbbbb"], "wave_id": "rdw-001-fixture0001",
 "first_seen": "2026-12-01T20:00:00Z", "last_seen": "2026-12-02T12:00:00Z", "evidence_hashes": ["26d8d953…"],
 "recommended_owner_action": "confirm the board token with the employer before any registry change",
 "cleanup_action": null, "sent": false, "approved": false}
```

`type` is one of `new`, `ongoing`, `escalation` or `resolution`.

## Runbook entry (one per new or escalated record)

```json
{"runbook_id": "rb-f736936e5840", "fingerprint": "4ff80ec0…", "class": "ongoing", "escalated": true, "severity": "page",
 "kind": "board_not_found", "board_key": "greenhouse:boltlabs", "shard_id": "greenhouse-001-bbbbbbbbbb",
 "wave_id": "rdw-001-fixture0001", "what_happened": "board_not_found (warning -> page): not_found_404",
 "evidence_to_inspect": {"alert_ids": ["ra-989b272e85fd"], "evidence_hashes": ["26d8d953…"],
   "event_evidence_hashes": ["c3493fa8…"], "rollout_fingerprint": "44e71f50…",
   "escalation_reason": "open since 2026-12-01T20:00:00Z; 2 notifications >= 2: escalate ticket -> page"},
 "do_not_automatically": ["expire, archive or clean up jobs for this source", "disable or remove the source",
   "write the registry or change a workflow", "send this alert", "retry faster or raise request rates"],
 "owner_gate": "owner reviews this entry; any registry rollback goes through the #945 rollback review and #943 gates",
 "rollback": "no automatic rollback; see the #946 rollout rollback review for rows added by the dry-run plan"}
```

## Alert state (`alert-routing-state-v1`; input and output)

```json
{"status": "DRY_RUN_ONLY", "contract_version": "alert-routing-state-v1", "generated_at": "2026-12-02T12:00:00Z",
 "note": "would-notify bookkeeping for the next dry run; nothing was sent",
 "alerts": {"4ff80ec0…": {"state": "open", "kind": "board_not_found", "severity": "page", "board_key": "greenhouse:boltlabs",
   "source_identity": {…}, "first_seen": "2026-12-01T20:00:00Z", "last_seen": "2026-12-02T12:00:00Z",
   "last_notified_at": "2026-12-02T12:00:00Z", "notify_count": 3}}}
```

- **Would-notify records** (`new`, `ongoing` with a target, `resolved`) set `last_notified_at` to the clock and add
  one to `notify_count`. The name says would-notify because nothing is sent.
- **Suppressed records** only refresh `last_seen`.
- **Resolved records** set `state: resolved`.
- **Blocked and duplicate records** leave the state unchanged.

## Outputs (`--out-dir`; refused under `data/` or `.github/`)

| File | Contents |
|---|---|
| `DRY_RUN_ONLY.alert_routing.json` | `status, contract_version, clock, versions, previous_state (loaded / missing_treated_as_all_new), wave_id, rollout_fingerprint, records[], groups[], summary` |
| `DRY_RUN_ONLY.alert_payload_drafts.json` | `{status, contract_version, sent: false, drafts[]}` |
| `DRY_RUN_ONLY.alert_runbook.json` | `{status, contract_version, entries[]}` |
| `DRY_RUN_ONLY.alert_state.json` | the next state |

- **Each `records[]` entry:** `fingerprint, class, reason, kind, input_severity, severity, escalated, target_label, wave_id, source_identity, board_key, shard_id, provider, first_seen, last_seen, evidence[], cleanup_action: null`.
- **`summary`:** `counts` per class, `suppressed`, `groups`, `payload_drafts`, `escalations`, `runbook_entries`, `cleanup_actions: []`, `alerts_sent: false`, `approved: false` and `live_claim: false`.

## Sample (`scripts/fixtures/alert_routing_dry_run`; the alerts and simulation files are #946's own CLI output for its fixture)

Clock `2026-12-02T12:00:00Z`, with the previous state and source health as in the fixtures:

| Board / kind | Class | Severity → target | Why |
|---|---|---|---|
| ashby:foxtrot source_down | suppressed_cooldown | page | notified 30 min ago, cooldown 60 |
| greenhouse:boltlabs board_not_found | ongoing, **escalated** | ticket → page, `owner_email` | 2 notifications ≥ rule's 2 |
| ashby:moebel incomplete_board | ongoing | ticket, `ops_channel` | cooldown 240 has passed |
| lever:hotel rate_limited | conflicting | — | source health `completed` at the clock |
| ashby:echo source_down (previously open) | resolved | `owner_pager` resolution | absent now, health `completed` |
| greenhouse:retired stale (previously open) | blocked | — | absent, recovery unconfirmed |
| delta incomplete_board, cobalt freshness_lag, golf conflicting_evidence, acmerobotics duplicate_repost_rate | new | ticket, `ops_channel` | no open alert |
| coverage_gap_country US, coverage_gap_occupation design | new | digest, `weekly_report` | no open alert |

Counts: new 6, ongoing 2, resolved 1, suppressed_cooldown 1, suppressed_duplicate 0, blocked 1, conflicting 1.
That gives 9 groups and 9 drafts, 1 escalation and 7 runbook entries. There are 0 cleanup actions and nothing sent.

Replaying the written state one minute later, with the same alerts and health as of the new clock, gives no new
records and no drafts.

## Not done here

Sending anything, adding a delivery path, using a real address, webhook, token or secret, changing workflows, and
any cleanup, expiry, archive or source disabling. Turning on delivery stays #943 owner gate `alert_delivery`.
