# Unsupported-vendor triage (`unsupported-triage-v1`)

The owner export (sha256 `6bcad63a…a332f615`) tags 307 rows `ats_found:<vendor>(unsupported)`. #1005 counted them; this triage assigns each one a disposition. It is offline: no fetches, and no writes to the registry, scheduled or seed files.

| Fact | Value |
|---|---|
| Code | `scripts/scraper/custom_connector_scale/triage.py` |
| Files | `scripts/scraper/custom_connector_scale/routing/unsupported/{recruitee,personio}.json` and `triage_summary.json` |
| Tests | `scripts/scraper/custom_connector_scale/test_triage_shards.py` |

## The 307 rows

| vendor | rows | disposition | blocker |
|---|---|---|---|
| keka | 70 | excluded | `go_ahead_gated`: no connector; the owner's go-ahead comes first |
| zoho_recruit | 36 | excluded | `go_ahead_gated` |
| bamboohr | 34 | excluded | `adapter_unvalidated`: `scripts/adapters/bamboohr.ts` exists, but no lane PR has validated it |
| gem | 23 | excluded | `no_connector` |
| rippling | 23 | excluded | `no_connector` |
| workable | 23 | excluded | `validator_banned`: the adapter exists, but `scripts/test-ingest-board-scale.ts` bans workable |
| jazzhr | 13 | excluded | `no_connector` |
| oracle | 13 | excluded | `no_connector` |
| breezy | 11 | excluded | `sample_blocked`: waits for one real feed sample (`ats-sample-request.md`) |
| successfactors | 8 | excluded | `no_connector` |
| teamtailor | 8 | excluded | `sample_blocked` |
| greenhouse | 7 | excluded | `export_tagged_unsupported`: the earlier crawl tagged these greenhouse rows unsupported, and there is no board evidence, so they are not moved into the greenhouse manifest |
| **personio** | **7** | **manifest_routed** | none: 7 DRAFT entries |
| icims | 6 | excluded | `no_connector` |
| **recruitee** | **6** | **manifest_routed** | none: 6 DRAFT entries |
| eightfold | 5 | excluded | `no_connector` |
| careers_page | 3 | excluded | `not_a_vendor`: the tag names no ATS; the owner decides whether these join the custom crawl |
| freshteam | 3 | excluded | `go_ahead_gated` |
| pinpoint | 3 | excluded | `no_connector` |
| homerun | 2 | excluded | `no_connector` |
| taleo | 2 | excluded | `no_connector` |
| jobvite | 1 | excluded | `no_connector` |
| **total** | **307** | 13 routed + 0 already routed + 294 excluded | |

- Every row appears once, in a manifest, `already_routed` or `excluded_rows`. `triage_summary.json` lists each excluded row's `source_row`, `company_name`, `vendor` and `blocker`.
- The per-vendor counts equal #1005's `routing_summary.json` `out_of_scope.unsupported.by_vendor`, and a test pins this.
- `already_routed` is 0 because the registry, scheduled config and seed config hold no recruitee or personio rows today.

## The recruitee and personio manifests

The entries use the same shape as `ats-routing-manifest-schema.md`, with these differences:
- Each entry is `unresolved`, with `target: null` and `enabled: false`.
- `ats_evidence` carries the export's own tag verbatim: `ats_classification=ats_found:<vendor>(unsupported) (…)`.
- `triage.validate` applies the same rules as `routing.validate` and also checks that tag. `routing.py` is unchanged.

**Two limits, both outside this lane:**
- **Planner validator:** this lane carries #997's widening of `scripts/test-ingest-board-scale.ts`, byte-identical (#997 is still open). With it, recruitee and personio entries are accepted only as `enabled:false`.
  - `scripts/test-recruitee-personio-closeout.ts` proves the 13 rows' only planner error is the missing target.
  - It also pins the allow-list to greenhouse, ashby, lever, recruitee and personio.
- **Owner review before handover (export names, kept verbatim):**
  - Rows 5551 (`full.io`) and 5552 (`fullcreative.com`) are both "Full Creative". The validator rejects the pair as a duplicate company; without 5552, the other 12 validate together.
    - **Owner decision (2026-12-01): keep both rows for now.** Both stay in the draft manifest, and the closeout test keeps pinning the duplicate. Any handover of planner entries must pass only one of the two until the owner decides further.
  - Rows 2527 "Careers | dss⁺ Consulting", 6491 "Homepage", 6492 "Homepage (2)" and 7396 "Job list" carry page titles, not company names.
  - Renaming any of them here would fabricate a field.
- **Resolving targets:** `routing resolve` fills a target only for a board that `ats_detect` calls supported. `ats_detect` lists recruitee and personio as unsupported, so these 13 entries stay unresolved until the owner changes that.

## Rebuild (offline)

```
python -m scripts.scraper.custom_connector_scale.triage build --sheet-csv <export> --out-dir scripts/scraper/custom_connector_scale/routing/unsupported
python -m scripts.scraper.custom_connector_scale.triage validate --manifest scripts/scraper/custom_connector_scale/routing/unsupported/recruitee.json --sheet-csv <export>
```

The CLI refuses to write into `data/`, `scripts/config/` or `.github/`.
