# Unsupported-vendor triage (`unsupported-triage-v1`)

The owner export (sha256 `6bcad63a…a332f615`) tags 307 rows `ats_found:<vendor>(unsupported)`. #1005 counted them; this triage assigns each one a disposition. It is offline: no fetches, and no writes to the registry, scheduled or seed files.

| Fact | Value |
|---|---|
| Code | `scripts/scraper/custom_connector_scale/triage.py` |
| Files | `scripts/scraper/custom_connector_scale/routing/unsupported/{recruitee,personio,bamboohr,keka,zoho_recruit,gem}.json` and `triage_summary.json` |
| Tests | `scripts/scraper/custom_connector_scale/test_triage_shards.py` |

## The 307 rows

| vendor | rows | disposition | blocker |
|---|---|---|---|
| keka | 70 | **manifest (DRAFT)** | none for the draft. Adapter on main via #1012 (`372bea9f`); main's planner validator still allows only greenhouse/ashby/lever |
| zoho_recruit | 36 | **manifest (DRAFT)** | none for the draft. Adapter on main via #1012 (`372bea9f`); main's planner validator still allows only greenhouse/ashby/lever |
| bamboohr | 34 | **manifest (DRAFT)** | none for the draft. `scripts/adapters/bamboohr.ts` is on main and its fixes are in open #1016; main's planner validator still allows only greenhouse/ashby/lever |
| gem | 23 | **manifest (DRAFT)** | none for the draft. Adapter on main via #1012 (`372bea9f`); main's planner validator still allows only greenhouse/ashby/lever; token extraction in open #1013 |
| rippling | 23 | excluded | `pending_adapter` (#1017) |
| workable | 23 | excluded | `validator_banned`: the adapter exists, but `scripts/test-ingest-board-scale.ts` bans workable |
| jazzhr | 13 | excluded | `pending_adapter` (#1014) |
| oracle | 13 | excluded | `pending_adapter` (#1019) |
| breezy | 11 | excluded | `sample_blocked`: waits for one real feed sample (`ats-sample-request.md`) |
| successfactors | 8 | excluded | `no_connector` |
| teamtailor | 8 | excluded | `sample_blocked` |
| greenhouse | 7 | excluded | `export_tagged_unsupported`: the earlier crawl tagged these greenhouse rows unsupported, and there is no board evidence, so they are not moved into the greenhouse manifest |
| **personio** | **7** | **manifest_routed** | none: 7 DRAFT entries |
| icims | 6 | excluded | `no_connector` |
| **recruitee** | **6** | **manifest_routed** | none: 6 DRAFT entries |
| eightfold | 5 | excluded | `pending_adapter` (#1019) |
| careers_page | 3 | excluded | `not_a_vendor`: the tag names no ATS; the owner decides whether these join the custom crawl |
| freshteam | 3 | excluded | `go_ahead_gated` |
| pinpoint | 3 | excluded | `no_connector` |
| homerun | 2 | excluded | `no_connector` |
| taleo | 2 | excluded | `no_connector` |
| jobvite | 1 | excluded | `no_connector` |
| **total** | **307** | 176 routed (keka 70, zoho_recruit 36, bamboohr 34, gem 23, personio 7, recruitee 6) + 0 already routed + 131 excluded | |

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
  - Renaming any of them here would fabricate a field. The resolutions below are recorded only; no manifest changes.
- **Resolving targets:** `routing resolve` fills a target only for a board that `ats_detect` calls supported. `ats_detect` lists recruitee and personio as unsupported, so these 13 entries stay unresolved until the owner changes that.

### Page-title rows: name resolution from existing evidence (2026-12-01, no fetch)

**Evidence on disk.** For these four rows, the only evidence is the owner export (sha256 `6bcad63a…`): `company_name`, `url` and `ats_classification` per row.
- **No vendor board evidence:** no recruitee board was fetched or resolved for any row. `target` is null, and there is no `ats_discovery` output.
- **No company-site evidence:** no page from these sites was captured.
- **Nothing else matches:** the URLs and names appear in no other committed artifact, and in no other row of the export.

| row | stated name | stated URL | evidence | result |
|---|---|---|---|---|
| 2527 | `Careers \| dss⁺ Consulting` | https://consultdss.com/about/careers | export row 2527: the stated title has a `Careers \|` page prefix before `dss⁺ Consulting`, and the URL's host (`consultdss.com`) is consistent with it | **resolved: `dss⁺ Consulting`**, read from the stated text by dropping the page prefix. The legal entity name is not evidenced. |
| 6491 | `Homepage` | https://framestore.com/careers | export row 6491 only. The name states nothing, and the domain is the only signal. | **unresolved: owner** |
| 6492 | `Homepage (2)` | https://skycell.ch/about-us/careers | export row 6492 only | **unresolved: owner** |
| 7396 | `Job list` | https://qualifyze.com/careers | export row 7396 only | **unresolved: owner** |

**For the owner:** the names for rows **6491** (framestore.com), **6492** (skycell.ch) and **7396** (qualifyze.com).
- A name read off a domain would be a guess, so none is proposed.
- Either supply the names, or have the owner's live fetch capture each careers page or recruitee board. The page's stated organization name then resolves the row.
- Rows 5551 and 5552 ("Full Creative") stay as decided above.

**Owner decision (2026-12-01): leave rows 6491, 6492 and 7396 for the live run.**
- They keep their export names verbatim and stay `unresolved` with `enabled:false`.
- The owner's live run resolves each name from the organization name stated on its captured careers page or recruitee board.
- Until then, no planner entry for these three is handed over.

## Rebuild (offline)

```
python -m scripts.scraper.custom_connector_scale.triage build --sheet-csv <export> --out-dir scripts/scraper/custom_connector_scale/routing/unsupported
python -m scripts.scraper.custom_connector_scale.triage validate --manifest scripts/scraper/custom_connector_scale/routing/unsupported/recruitee.json --sheet-csv <export>
```

The CLI refuses to write into `data/`, `scripts/config/` or `.github/`.
