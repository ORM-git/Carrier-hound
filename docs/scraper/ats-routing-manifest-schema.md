# ATS routing manifest (`ats-routing-manifest-v1`)

**What these files are:** DRAFT manifests for custom_or_unknown rows that an earlier owner crawl found on a supported ATS. The supported ATSs are ashby, greenhouse, lever and smartrecruiters.

| Fact | Value |
|---|---|
| Code | `scripts/scraper/custom_connector_scale/routing.py` |
| Files | `scripts/scraper/custom_connector_scale/routing/{ashby,greenhouse,lever,smartrecruiters}.json` and `routing_summary.json` |

**What they are not:**
- They are not in `data/ats-company-registry.json`, `scripts/config/companies-scheduled.json`, `scripts/config/companies-seed.json` or `scripts/scraper/company_seeds.json`.
- They are never executed by this code. Every entry is `enabled: false`.
- The CLI refuses to write into `data/`, `scripts/config/` or `.github/`.

## Why every built entry has `target: null`

The owner export states three things per row: the vendor (`ats_classification=ats_found:<vendor>`), the company name, and the company's **own** URL. It never states the ATS board URL or token.

A token guessed from the company name would be a fabricated field, so a built entry is `status: "unresolved"`. Its `reason` starts with `missing_token`.

Only `routing resolve` fills a target, and only from `scripts.scraper.ats_discovery discover` output for the page the owner fetched at `stated_url`. It resolves an entry only when that page links exactly one board, on a supported ATS of the manifest's own vendor.

## Manifest (one file per vendor)

| key | value |
|---|---|
| `contract_version` | `"ats-routing-manifest-v1"` |
| `kind` | `"ats_routing_manifest"` |
| `vendor` | one of `ashby`, `greenhouse`, `lever`, `smartrecruiters`; must equal every entry's `vendor` |
| `draft` | `true` |
| `note`, `vendor_note` | text; `vendor_note` is null except for smartrecruiters (the TS planner bans it) |
| `input_sha256` | sha256 of the export the manifest was built from |
| `count` | number of entries |
| `entries` | list, ordered by `source_row` |
| `resolved` | only on `resolve` output: count of `resolved_unverified` entries |

## Entry

Keys exactly, in this order:

| key | built (`unresolved`) | after `resolve` (`resolved_unverified`) |
|---|---|---|
| `source_row` | export `row_number` (int), unique per manifest | same |
| `company_name` | export `company_name`, **verbatim** | same |
| `vendor` | from `ats_classification` | same |
| `stated_url` | export `url`, **verbatim** | same |
| `ats_evidence` | `"ats_classification=ats_found:<vendor> (owner export, earlier crawl)"` | same |
| `status` | `"unresolved"` | `"resolved_unverified"` |
| `reason` | `missing_token: …` | `ats_discovery`'s reason. An entry that does not resolve keeps `unresolved` with `missing_token: discovery <status>: …`, `missing_token: no discovery result for this row` or `vendor_mismatch: page links <board_key>, export says <vendor>` |
| `target` | `null` | the board token `ats_discovery` read from the page |
| `board_key` | `null` | `<vendor>:<token>` |
| `token_evidence` | `null` | the page URLs the board was read from |
| `linked_only` | `null` | `true` if the board was only linked (it may be a partner's) |
| `planner_entry` | `null` | `{id: "<vendor>-<token>", name: company_name, type: vendor, target: token, enabled: false}`: the scheduled-planner shape, still disabled |
| `enabled` | `false` | `false` |

**Validation** (`routing validate`, run by the tests) rejects any of the following:
- a missing or extra key;
- `enabled` that is not the boolean `false`;
- an unresolved entry carrying a target;
- a resolved entry without evidence, or whose planner entry differs from the shape above;
- a duplicate row.

With `--sheet-csv`, it also rejects any `company_name`, `stated_url` or vendor that differs from the export.

## `routing_summary.json`

| key | content |
|---|---|
| `supported_rows` | total rows checked; always equals the sum of `manifest_counts` plus `excluded.already_routed` |
| `already_routed` | rows whose company (normalized name) already appears under the **same vendor** in the registry, scheduled or seed config (read-only). Each names the file and id it matched. This is a name match, so review it before treating a row as covered. |
| `out_of_scope` | `workday` (backend lane owns Workday) and `unsupported` (counts by vendor; no connector, or awaiting samples or the owner's go-ahead) |
