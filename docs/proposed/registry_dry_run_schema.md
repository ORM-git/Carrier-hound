# Registry dry-run merge plan: schema (`registry-dry-run-v1`)

`scripts/scraper/registry_dry_run.py` is an offline planner. It combines #933 verified-board proposal waves with
optional #944 career-page discovery and #939 coverage-matrix output into a registry merge plan for owner review.

It **never writes `data/ats-company-registry.json`**, a workflow, or a database. It fetches nothing, verifies nothing
and enables nothing. Every artifact is named and stamped `DRY_RUN_ONLY`. A plan without a valid owner approval for
its exact fingerprint is `applyable: false`, and its registry artifact carries no entries. It imports none of
#933, #939 or #944; their contract versions are checked by value.

```
python -m scripts.scraper.registry_dry_run --registry data/ats-company-registry.json \
    --registry-schema ats-company-registry-list-v1 --waves out/wave_001.json [out/wave_002.json ...] \
    [--discovery discovery_report.json] [--coverage-matrix ats_coverage_matrix.json] [--approval approval.json] \
    --analysis-date 2026-12-01 --out-dir out/dry-run/
```

## Versions (all explicit, all checked)

| Input | Required |
|---|---|
| registry | `--registry-schema ats-company-registry-list-v1`. The file has no version field, so the caller must state it. Every entry must have exactly `id, name, company, ats, type, token, target, country_hint, enabled`, with no duplicate id or `ats`/`token`. |
| waves | `contract_version: verified-board-pipeline-v1`, `kind: verified_board_proposal_wave` (#933) |
| discovery | `contract_version: career-page-discovery-v1` (#944 `discovery_report.json`) |
| coverage matrix | `contract_version: ats-coverage-matrix-v1` (#939). Its `row02.counts` are echoed as `summary.coverage_context` for context only. |
| approval | `contract_version: registry-dry-run-approval-v1` |

A mismatch raises an error and no plan is written.

## Normalization (originals are kept in `provenance`)

| Field | Rule |
|---|---|
| provider | lowercased |
| token | casefolded (the registry's tokens are all lowercase) |
| board URL | `ats_detect.normalize_url` |
| company name | NFKC, casefolded, punctuation-insensitive; legal suffixes are not stripped (`Acme` ≠ `Acme Inc`) |
| domain | IDNA host without `www.`, from `original_website_url` |
| source row, evidence hash | carried unchanged |

## Classification

**Proposal records** are checked in this order:

1. **blocked:** `status != verified` (`not_verified:<status>`).
2. **invalid:** any of `contract_version_mismatch`, `missing_provider`, `missing_token`, `missing_board_url`,
   `missing_board_id`, `http_status_not_200`, `missing_sample_job_evidence` (sample job count < 1),
   `missing_evidence_hash`, `unknown_evidence_kind`, `missing_source_row` or `missing_company_name`.
3. **invalid:** `unsupported_provider:<p>` for anything outside greenhouse, lever and ashby, the providers this
   registry carries and `board-ingest.yml` dispatches. #933's smartrecruiters and workday belong in
   `company_seeds.json`, not here. This is never an adapter candidate.
4. **invalid:** `malformed_board_url:<ats_detect status>`, or `board_url_does_not_match_provider_token`.
5. Within the plan, between eligible proposals:
   - the same board for different companies is a **conflict** (`provider_token_conflict`) on both;
   - the same board twice keeps the first and **skips** the rest (`duplicate_proposal_of_row:<n>`);
   - the same domain with different boards is a **conflict** (`domain_conflict`) on both.
6. Against the registry:
   - same `ats`/`token` with a different company → **conflict** (`company_name_mismatch`);
   - same `ats`/`token` and same company, but `type ≠ ats` or `target ≠ token` → **update**
     (`registry_identity_fields_differ_from_canonical`); `enabled` is never touched;
   - same `ats`/`token` and same company otherwise → **skip** (`exact_duplicate_already_registered`);
   - same provider and company under another token → **conflict** (`provider_token_conflict`);
   - otherwise → **add** (`verified_proposal_not_in_registry`).

**Discovery records** are always **blocked** (`discovery_only: needs #883/#933 verified-board evidence`).
`provenance.superseded_by_verified_proposal` lists any of their boards that a verified proposal already covers.

Every conflict keeps both evidence records (`{from: proposal|registry, record}`).

**Waves.** Adds are ordered by `(source_row, key)`. The first wave holds up to 200 and later waves up to 1000
(#933's caps, unchanged). Wave ids are `rdw-<nnn>-<sha10 of keys>`.

## Owner-approval manifest (`registry-dry-run-approval-v1`)

This contract is tested with fixtures only. Nothing in this repository creates a real approval.

```json
{"contract_version": "registry-dry-run-approval-v1", "scope": "registry_write",
 "plan_fingerprint": "<plan.plan_fingerprint>", "approved_by": "<name>", "approval_ref": "<issue/PR/link>",
 "approved_at": "2026-11-30T00:00:00Z", "expires_at": "2026-12-31T00:00:00Z"}
```

`approved_for_owner_apply` requires every field, `scope == registry_write`, an exact `plan_fingerprint` match, and
`approved_at <= analysis_date <= expires_at`. Anything else is `blocked`, with `problems[]` such as
`approval_manifest_missing`, `approval_plan_fingerprint_mismatch`, `approval_expired_or_not_yet_valid`,
`approval_scope_not_registry_write` or `approval_<field>_missing`.

Extra keys are listed in `ignored_fields` and never count. Examples are fixture counts, coverage-matrix summaries,
preflight docs and `offline_tests_passed`. The fingerprint covers the base registry hash, the versions, the exact
rows to add and the update keys. Any change to the plan invalidates an approval.

## Files (`--out-dir`; refused under `data/` or `.github/`, or when named `ats-company-registry.json`)

| File | Contents |
|---|---|
| `DRY_RUN_ONLY.plan.json` | `status: DRY_RUN_ONLY`, `contract_version`, `versions`, `analysis_date`, `base_registry_sha256`, `base_registry_entries`, `plan_fingerprint`, `approval`, `applyable`, `summary`, `waves`, `candidates[]` (`kind, wave, key, normalized, provenance, evidence, action, reasons`) |
| `DRY_RUN_ONLY.registry.json` | `{status, contract_version, registry_schema, plan_fingerprint, base_registry_sha256, applyable, entries, withheld_reason}`. `entries` is the merged list only when `applyable`, and `null` otherwise. It is wrapped in an object, so it can never be dropped in as the bare-list registry. Added rows are `enabled: false` with no `country_hint`, because country is never inferred. |
| `DRY_RUN_ONLY.rollback.json` | `{status, contract_version, plan_fingerprint, base_registry_sha256, applyable, remove[], restore[]}`. `remove` has `id, ats, token, source_row, evidence_hash` for each add; `restore` holds the prior registry rows for each update. `apply_rollback()` removes only rows that match `id`, `ats` and `token` and are still `enabled: false`, then restores updated rows. |

`summary` holds `counts` by action, `reasons`, `unsupported_providers`, `missing_evidence_rows`,
`source_rows_by_action`, `adds_from_fixture_evidence` and `coverage_context` (context only).

## Sample (`scripts/fixtures/registry_dry_run`, synthetic; approval fingerprint mismatched on purpose)

Counts are add 2, update 1, skip 1, conflict 4, blocked 4, invalid 4.

| Row | Key | Action | Reason |
|---|---|---|---|
| 2 | greenhouse:acmerobotics | add | verified_proposal_not_in_registry |
| 3 | greenhouse:existingco | skip | exact_duplicate_already_registered |
| 4 | lever:boltlabs | conflict | company_name_mismatch (registry: "Bolt Industries") |
| 5 | ashby:cobalt-new | conflict | provider_token_conflict (registry: ashby:cobalt, same company) |
| 6, 7 | greenhouse:deltaone / deltatwo | conflict | domain_conflict (`delta.example`) |
| 8, 13 | workable:echo, smartrecruiters:indialtd | invalid | unsupported_provider |
| 9 | greenhouse:foxtrot | invalid | missing_sample_job_evidence |
| 10 | lever:golf | blocked | not_verified:unverified |
| 11 | ashby:moebel ("Größe Möbel GmbH") | add | verified_proposal_not_in_registry |
| 12 | greenhouse:hotel | update | registry_identity_fields_differ_from_canonical (`target: hotel-old`) |
| 14 | greenhouse:juliet | invalid | board_url_does_not_match_provider_token |
| 2, 20, 21 (discovery) | — | blocked | discovery_only (row 2 superseded by greenhouse:acmerobotics) |

Plan header:

```json
{"status": "DRY_RUN_ONLY", "contract_version": "registry-dry-run-v1",
 "versions": {"dry_run": "registry-dry-run-v1", "registry_schema": "ats-company-registry-list-v1",
              "proposal": "verified-board-pipeline-v1", "discovery": "career-page-discovery-v1", "matrix": "ats-coverage-matrix-v1"},
 "base_registry_sha256": "03711692…", "base_registry_entries": 4, "plan_fingerprint": "3ade3aeb…",
 "approval": {"state": "blocked", "problems": ["approval_plan_fingerprint_mismatch"],
              "ignored_fields": ["coverage_matrix_counts", "fixture_count", "offline_tests_passed", "preflight_doc"]},
 "applyable": false,
 "waves": [{"wave_id": "rdw-001-ac765659b7", "cap": 200, "count": 2, "keys": ["greenhouse:acmerobotics", "ashby:moebel"]}]}
```

One candidate:

```json
{"kind": "verified_board_proposal", "wave": 1, "key": "ashby:moebel", "action": "add",
 "reasons": ["verified_proposal_not_in_registry"],
 "normalized": {"provider": "ashby", "token": "moebel", "board_url": "https://jobs.ashbyhq.com/moebel",
                "company_name": "grösse möbel gmbh", "domain": "xn--mbel-5qa.example", "source_row": 11,
                "evidence_hash": "71c752cb…"},
 "provenance": {"company_name": "Größe Möbel GmbH", "original_website_url": "https://möbel.example",
                "board_url": "https://jobs.ashbyhq.com/moebel", "source_row": 11, "source_version": "sheet-fixture-v1",
                "checked_at": "2026-11-30T00:00:00Z", "board_id": "ashby:moebel", "evidence_kind": "fixture"},
 "evidence": [{"from": "proposal", "record": "<#933 wave record, verbatim>"}]}
```

Registry artifact (blocked):

```json
{"status": "DRY_RUN_ONLY", "contract_version": "registry-dry-run-v1", "registry_schema": "ats-company-registry-list-v1",
 "plan_fingerprint": "3ade3aeb…", "base_registry_sha256": "03711692…", "applyable": false, "entries": null,
 "withheld_reason": ["approval_plan_fingerprint_mismatch"]}
```

Rollback:

```json
{"status": "DRY_RUN_ONLY", "plan_fingerprint": "3ade3aeb…", "base_registry_sha256": "03711692…", "applyable": false,
 "remove": [{"id": "greenhouse-acmerobotics", "ats": "greenhouse", "token": "acmerobotics", "source_row": 2, "evidence_hash": "299554f8…"},
            {"id": "ashby-moebel", "ats": "ashby", "token": "moebel", "source_row": 11, "evidence_hash": "71c752cb…"}],
 "restore": [{"id": "greenhouse-hotel", "name": "Hotel", "company": "Hotel", "ats": "greenhouse", "type": "greenhouse",
              "token": "hotel", "target": "hotel-old", "country_hint": "global", "enabled": true}]}
```

**Checked out of tree, not committed:** we ran the planner on #933's own CLI output for its fixture (#939's head
`e18f9c96`, which includes #933), #944's CLI output, and the real `data/ats-company-registry.json` (277 entries,
read only). Result: add 2 (rows 2 and 5), blocked 13 (discovery-only), `applyable: false`, registry file unchanged.

## Not done here

Applying the plan, writing the registry, enabling any board, live verification, country inference, adapter work or
workflow changes. A dry-run plan does not mean any board is live, approved or enabled.
