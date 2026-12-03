# Scraper release evidence bundle: schema (`release-evidence-bundle-v1`)

`scripts/scraper/release_evidence_bundle.py` is an offline packager for the scraper dry-run stack. It:
- verifies every artifact's hash, contract and non-live status;
- cross-checks board identity and counts across artifacts;
- writes one owner-reviewable packet.

The top-level status is **`OWNER_REVIEW_REQUIRED`** or **`BLOCKED`**, never `APPROVED` or `READY_FOR_LIVE`. It
approves, signs, activates, fetches, sends and writes nothing outside `--out-dir`. A complete bundle is not owner
approval, live readiness, production capacity or alert delivery. It imports only `ats_detect` from main, and reads
every stack artifact as a file.

```
python -m scripts.scraper.release_evidence_bundle bundle --manifest artifacts.json --out-dir out/      # exit 0 review / 1 blocked
python -m scripts.scraper.release_evidence_bundle verify --manifest artifacts.json --bundle out/release_bundle_manifest.json
```

## Artifact manifest (`release-artifact-manifest-v1`, input)

```json
{"contract_version": "release-artifact-manifest-v1", "generated_at": "2026-12-02T00:00:00Z",
 "artifacts": [{"type": "registry_dry_run", "path": "artifacts/registry_dry_run.plan.json", "producing_pr": 945,
                "branch": "cm/scraper-registry-dry-run", "contract_version": "registry-dry-run-v1",
                "sha256": "1cfcd12e…", "status": "DRY_RUN_ONLY"}, …]}
```

Paths are relative to the manifest file. `generated_at` is supplied by the caller; the clock is never read.

| `type` | Expected `contract_version` | PR | The artifact's own non-live markers (checked as well as the declared status) |
|---|---|---|---|
| `verified_board_proposals` | `verified-board-pipeline-v1` | #933 | `kind == verified_board_proposal_wave` |
| `shard_plan` | `ingest-scale-plan-v1` | #937 | `enabled: false`, `alerts_sent: false`, `requests_made: 0` |
| `coverage_matrix` | `ats-coverage-matrix-v1` | #939 | `live_coverage_claim: false` |
| `policy_preflight` | `scraper-activation-preflight-v1` | #943 | `requests_made: 0`, `legal_conclusion: null` |
| `career_discovery` | `career-page-discovery-v1` | #944 | `requests_made: 0`, `verified: 0` |
| `registry_dry_run` | `registry-dry-run-v1` | #945 | `status: DRY_RUN_ONLY` |
| `rollout_simulation` | `ingest-rollout-simulation-v1` | #946 | `status: DRY_RUN_ONLY`, `summary.alerts_sent: false`, `summary.cleanup_performed: false` |
| `rollout_alerts` | `ingest-rollout-simulation-v1` | #946 | `status: DRY_RUN_ONLY`, `sent: false` (#946 writes its alerts to a separate file, so this is a required companion) |
| `alert_routing_dry_run` | `alert-routing-dry-run-v1` | #947 | `status: DRY_RUN_ONLY`, `summary.alerts_sent: false`, `summary.approved: false` |

**Status allowlist (`release-status-allowlist-v1`):** `DRY_RUN_ONLY`, `TEST_ONLY`, `PROPOSAL`, `OFFLINE_EVIDENCE`.
The bundle is blocked if a declared status is outside this list, if an artifact's own `status` is outside it or
differs from the declared status, or if a non-live marker is missing. That rules out anything live, applied,
activated, approved, enabled or ready for live.

## Checks

**Integrity checks.** Any failure gives `BLOCKED`.

| Check | Fails when |
|---|---|
| `missing_artifact` | a required type is absent (names the type) |
| `duplicate_artifact` | a type is listed twice |
| `unknown_artifact_type` | a type is not in the table above |
| `artifact_unreadable` | the file is missing or is not UTF-8 JSON |
| `hash_mismatch` | the file's sha256 is not the declared one (names the type and path, with declared and actual) |
| `contract_version_missing`, `contract_version_unknown` | the declared or the artifact's version is absent, or differs from the table |
| `live_or_unknown_status`, `non_live_marker_missing` | see the allowlist above |

**Cross-checks** run only when every artifact is verified. A difference is reported as `conflicting` with both
values and gives `BLOCKED`; nothing is reconciled.

| Check | Compares |
|---|---|
| `board_identity` | For every board key named in #933, #937, #945, #946 (boards and alerts) and #947: `provider`, `token` (casefolded), `board_url` (normalized), `source_row`, `evidence_hash`, `registry_action`, `shard_id`, `wave` and `wave_id`, wherever two artifacts both carry the field. Each conflict is `{board_key, field, a: {artifact, value}, b: {artifact, value}}`. |
| `proposals_vs_registry` | #933 verified records, compared with #945 proposal candidates |
| `registry_adds_vs_rollout` | #945 adds in the simulated wave, compared with #946's in-wave add boards |
| `rollout_shards_vs_shard_plan` | each #946 board's shard, compared with the #937 entry |
| `rollout_alerts_vs_routing` | #946 alert ids, compared with the alert ids in #947 record evidence (each alert routed exactly once) |
| `routing_suppressed_and_groups` | #947's summary `suppressed` and `groups`, compared with its records and groups |
| `wave_and_fingerprint_chain` | #945 `plan_fingerprint`, wave id and #946 `rollout_fingerprint`, compared with #946 and #947 |
| `discovery_vs_registry` | #944 record count, compared with #945 discovery-only candidates |
| `coverage_vs_registry` | #939 `row02.counts`, compared with #945 `summary.coverage_context` |
| `source_policy_preflight` | any #943 `active_code_path` count above 0 is `blocked` |

**Owner gates** are always listed with `owner_approval_required`, and are never satisfied by the bundle:
`merge_stack`, `registry_write`, `live_verification_wave`, `live_canary_rollout`, `alert_delivery`,
`adapter_build` and `country_rollout`. Approval fixtures inside #945 or #946 are contract tests and change no gate.

## Outputs

**`release_bundle_manifest.json`** fields:
- `status`, `contract_version`, `generated_at`, `status_allowlist`, `artifact_manifest_sha256`
- `artifacts[]`: `type, path, producing_pr, branch, contract_version, status, sha256, verified`
- `integrity_checks[]` and `cross_checks[]`: `check, result (passed|conflicting|blocked), detail, evidence`
- `blocked_gates[]`, `owner_gates[]` and `pr_refs`
- `claims`: `{approved: false, activated: false, live_evidence: false, alerts_delivered: false}`
- `bundle_sha256`: the sha256 of the canonical JSON of everything else

**`release_owner_summary.json`** and a rendered **`release_owner_summary.md`**:
- `status` and `bundle_sha256`;
- `code_complete_offline` (artifact, PR, contract, verified) and `fixture_only_evidence` (artifact, why);
- `owner_approvals_required` (gate, why, evidence) and `live_checks_required`;
- `rollback_notes`, `blocked_gates` and `not_claimed`.

**`release_approval_template.json`** (`release-owner-approval-v1`) has `bundle_sha256`, `bundle_status`,
`gates[]: {gate, decision: "", notes: ""}`, and `approved_by: ""`, `approved_at: ""`, `approval_ref: ""`. These
are **always blank**; the bundler never fills, signs or simulates approval.

**Tamper evidence.** `verify` re-hashes every artifact and the artifact manifest, and recomputes `bundle_sha256`.
It reports one of three problems:
- `artifact_modified:<type>`: any artifact byte changed;
- `artifact_manifest_modified`: the artifact manifest changed;
- `bundle_manifest_modified`: an edited bundle (for example `status` changed to `APPROVED`).

It exits 1 on any change.

## Sample (`scripts/fixtures/release_evidence_bundle`)

The `artifacts/` files are real CLI outputs, chained on a temporary merge of `origin/main` `8741f080` with the PR
heads below. The `.gitattributes` there keeps them byte-exact.

| PR | Head |
|---|---|
| #939 | `e18f9c96` (includes #933 and #937) |
| #944 | `688e6852` |
| #943 | `78e0da2a` |
| #945 | `f0528897` |
| #946 | `75384d1c` |
| #947 | `c97d9c80` |

The chain was: #933 → #937 → #939 → #944 → #945 (real registry, read only) → #946 → #947. The preflight artifact is
#943's checker run on #943's own head.

```json
{"status": "OWNER_REVIEW_REQUIRED", "contract_version": "release-evidence-bundle-v1", "generated_at": "2026-12-02T00:00:00Z",
 "status_allowlist": "release-status-allowlist-v1", "artifact_manifest_sha256": "e6f4fe54…", "blocked_gates": [],
 "owner_gates": [{"gate": "merge_stack", "status": "owner_approval_required"}, …7 gates],
 "pr_refs": [933, 937, 939, 943, 944, 945, 946, 947],
 "claims": {"approved": false, "activated": false, "live_evidence": false, "alerts_delivered": false},
 "bundle_sha256": "e4522f5a…"}
```

There are 11 checks: integrity plus 10 cross-checks, all `passed`. For example:

```json
{"check": "registry_adds_vs_rollout", "result": "passed",
 "evidence": {"a": {"source": "registry_dry_run.wave_adds", "value": ["ashby:societedemo", "greenhouse:acmerobotics"]},
              "b": {"source": "rollout_simulation.in_wave_adds", "value": ["ashby:societedemo", "greenhouse:acmerobotics"]}}}
```

### Finding: the stack as merged together is BLOCKED today

`policy_preflight.merged_tree_active.json` is #943's checker run on the merged tree. It reports
`active_code_path` for linkedin, indeed, naukri and glassdoor. The hits are two deny-lists that #943's reviewed
gate list does not cover yet:
- `scripts/scraper/ats_discovery.py:41 _SKIP_HOSTS` (#890);
- `scripts/scraper/seed_proposal.py:46-47 _THIRD_PARTY` (#883).

The checker fails closed, so a bundle built on that artifact is `BLOCKED` at `source_policy_preflight`, as
`test_source_policy_active_hits_block` shows. The fix belongs in #943 (two more reviewed `block` gates) and is
not made here.

## Not done here

Approving, signing, activating, merging, fetching, sending, writing the registry or a workflow, or any cleanup. The
bundle is the input to an owner review and nothing more.
