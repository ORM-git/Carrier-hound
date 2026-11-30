# ATS coverage and country inventory matrix: schema (`ats-coverage-matrix-v1`)

Offline analyzer, `scripts/scraper/ats_coverage_matrix.py`. It covers checklist rows 02, 13 and 76 as
**supplied-export evidence only**. It reads a company export, #933 proposal waves, a registry fixture, and optionally
#933's custom-pattern report and #937's shard plan. It writes one `ats_coverage_matrix.json`. There is no network
access, no registry, workflow, UI or SQL change, no dropdown edit and no adapter.

## Inputs

- **Company rows:** `source_row`, `source_version`, `company_name`, `website_url`, `known_ats_url`, and optional
  explicit `country` and `country_code`. Company, domain, board and URL-pattern handling is #933's own
  (`verified_board_pipeline.detect`), so dedupe and patterns match #933 exactly.
- **waves:** #933 `wave_NNN.json`. Only records with `contract_version == verified-board-pipeline-v1` and
  `status == verified` count as verified.
- **registry:** `ats`/`token` entries. A board found there is `already_registered`, never also a new verified proposal.
- **custom_report** (optional): #933 `custom_pattern_report.json`. Its pattern counts are re-derived and any
  difference is listed in `custom_report_check`.
- **shard_plan** (optional): #937 `ingest_scale_plan.json`. Its board keys are counted as `in_shard_plan`.
- **analysis_date:** supplied by the caller. `min_repeat` is the adapter-candidate threshold (default 2).

## Country rule

- Country comes only from `country` / `country_code`.
- **Codes:** trimmed and upper-cased. `UK` becomes `GB`.
- **Names:** mapped to codes only by an exact (case/space-folded) match in `fetchers.COUNTRY_NAMES`.
- **Statuses:**
  - `explicit`: one agreed code.
  - `conflicting`: the two fields disagree, or one of them can't be mapped (country `CONFLICTING`).
  - `missing`: no field supplied (country `UNKNOWN`).
  - `unrecognized_value`: supplied but not mappable (country `UNKNOWN`).
- Every company keeps its `country_evidence` (`field`, `raw`). TLD, domain words, language, logo, company name,
  headquarters and location are never read.

## Outputs

- **`companies[]`:** `source_row, source_version, company_name, normalized_domain, board_key, inventory_class, source,
  url_pattern, country, country_status, country_evidence, merged_rows`.
  - `inventory_class` is one of `verified_supported`, `already_registered`, `unverified_candidate`, `unsupported_ats`,
    `custom_page`, `ats_incomplete`, `conflicting_ats` or `invalid_input`.
  - `source` is the provider (for example `greenhouse`), the unsupported vendor (`workable`) or `custom`,
    `conflicting`, `incomplete` or `invalid`.
- **`duplicates[]`:** #933 duplicates, with the duplicate row's own country.
- **`matrix[]`:** one cell per (source, country) with counts for `verified_supported, already_registered,
  unverified_candidate, in_shard_plan, unsupported_ats, custom_page, ats_incomplete, conflicting_ats, invalid_input,
  excluded_duplicate`. Duplicates are counted under source `duplicate`.
- **`unknown_country`:** `{companies, source_rows}`. These are never assigned to a guessed country.
- **`row02`:** `label: supplied_export_inventory`, `export_versions`, and counts.
  `not_claimed: [competitor_coverage, live_unique_jobs, percentage_parity, jobs_target]`. No percentages.
- **`row13`:** `countries[]` (the same counts per country; `CONFLICTING` and `UNKNOWN` come last),
  `dropdown_action: out_of_scope`, `sql: out_of_scope`.
- **`row76.pattern_groups[]`:** `pattern, count, source_rows, is_adapter_candidate, candidate_reason`. They are sorted
  by count descending, then pattern. Possible reasons:
  - `repeated_explicit_url_evidence`
  - `below_threshold`
  - `no_career_path_evidence` (homepage or unrecognized path)
  - `lookalike_host_not_an_adapter`
- **`row76.adapter_candidates[]`:** `pattern, example_source_rows (≤5), observed_url_shapes, provider_family,
  count, confidence, unknowns, required_fixture_cases, adapter_built: false, works_live: "unknown",
  contract_version`.
  - `provider_family` is set only for an explicit vendor host (`ats:<vendor>`).
  - `confidence` is `vendor_host_repeated` or `url_shape_repeated`.
- **`coverage_gap_summary`:** `top_unsupported_patterns`, `countries_by_gap` (unsupported + custom),
  `unknown_country_companies`, `conflicting_country_companies`, `live_coverage_claim: false`.

## Sample (`scripts/scraper/fixtures/ats_coverage_matrix`, synthetic)

**Companies.** The fixture has 9 rows, giving 8 companies and 1 duplicate (row 10 duplicates row 2 by domain).

| Row | Company | Class | Country |
|---|---|---|---|
| 2 | Acme | verified (greenhouse) | IN, from the name "India" |
| 3 | Bolt | unverified candidate (lever) | IN |
| 4 | Cobalt | custom | DE |
| 5 | Delta (`.de` domain, no country field) | custom | **UNKNOWN** |
| 6, 7 | Echo, Foxtrot | unsupported (workable) | US |
| 8 | Golf (country India, code US) | custom | **CONFLICTING** |
| 9 | Hotel Cloud (verified, but already in the registry) | already_registered (ashby) | GB |

**Row 13 countries.**
- DE: 1 custom
- GB: 1 already registered
- IN: 1 verified, 1 unverified, 1 excluded duplicate
- US: 2 unsupported
- CONFLICTING: 1 custom
- UNKNOWN: 1 custom

**Row 76 adapter candidates.**
- `<domain>/careers` ×2 (rows 4 and 8), with shapes `<domain>/careers` and `<domain>/careers/*`.
- `ats:workable` ×2 (rows 6 and 7), with shapes `<sub>.workable.com/` and `<sub>.workable.com/j/*`.
- `<domain>/karriere` ×1 is below the threshold.
- Neither candidate has been built, and whether either would work live is unknown.

**#933 custom report check:** matches.

## Still gated (not done here)

The following stay with the owner or need live data:
- the dropdown decision and SQL (row 13)
- live coverage and job totals, and any competitor comparison (row 02)
- building, testing or activating an adapter (row 76)
- any registry write, workflow enablement, live fetch or country rollout
- row 51 (execution verification) and row 53 (data licensing), which are not coding tasks
