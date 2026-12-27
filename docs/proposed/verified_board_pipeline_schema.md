# Verified board pipeline: output schema (`verified-board-pipeline-v1`)

Offline only. `scripts/scraper/verified_board_pipeline.py` reads a supplied company export plus caller-supplied
fixture or cached-response evidence, and writes review files to `--out-dir`. It makes no request and writes no
registry, workflow or database. A wave file is a **proposal**: nothing in it is live or enabled.

## Input

- Company rows: `source_row` (positive int, unique), `source_version` (export version), `company_name`, `website_url`,
  optional `known_ats_url`. The CLI reads these from a CSV export through `company_sheet_intake.read_rows`.
- Evidence (JSON list), one record per checked board: `source_row` (or none, then bound by board), `provider`,
  `token` (Workday: `identifiers` `{tenant, wd_cluster, site}`), `board_url`, `http_status`, `sample_job_count`,
  `evidence_kind` (`fixture` | `cached_response`), optional `cached_body`. For Greenhouse, Lever, Ashby and
  SmartRecruiters a cached body is re-counted with `board_verify.classify`, using the connector's own field rules.
- `checked_at`: supplied by the caller and copied into every record. The pipeline never reads the clock.

## Files

| File | Contents |
|---|---|
| `pipeline_report.json` | counts, every company with its bucket, candidates and provenance, duplicates, verification records, unmatched evidence |
| `verification_plan.json` | batches (`vb-<n>-<hash10>`) of supported candidates, sorted by provider then board; per-host politeness; retry policy; `requests_made: 0` |
| `checkpoint.json` | `input_fingerprint`, `next_index`, `verified_board_keys`, `verified_records` (resume with `--checkpoint`) |
| `custom_pattern_report.json` | custom-page and unsupported-ATS companies grouped by URL pattern, count descending |
| `wave_NNN.json` | verified proposals: wave 1 up to 200, later waves up to 1000, ordered by source row |

## Company buckets

- `supported_candidate`: exactly one supported board found in an explicit URL.
- `conflicting`: more than one board, with every candidate kept. These are left out of the plan and the waves.
- `ats_incomplete`: a supported provider with no usable identifier.
- `unsupported_ats`: a known vendor with no connector.
- `custom_or_unknown`: a marketing site, custom careers page or lookalike host.
- `invalid_input`: no URL, an unparseable URL, a blank company name or a malformed CSV row.

**Duplicates:** a later row that shares a website domain or a board with an earlier row is listed in `duplicates`. Its
board candidates are kept on the earlier row, and names are never compared.

## Verification record (also the wave record)

`contract_version, company_name, source_row, source_version, original_website_url, checked_at, provider, token,
identifiers, board_id, board_url, sample_job_count, http_status, evidence_kind, evidence_hash, status, reason, retry,
candidates, evidence`

- `status`:
  - `verified`: provider, token, a board URL that resolves to the same board, `http_status` 200 and a sample job count of at least 1, all from fixture or cached evidence.
  - `unverified`: `reason` lists what is missing or wrong, for example `missing_token`, `board_url_mismatch`, `http_404_not_found`, `http_429_rate_limited_retry_later`, `zero_sample_jobs` or `no_evidence_supplied`.
  - `conflicting`: the company has several candidate boards, or its evidence records disagree.
- `token` for Workday is `tenant/wd_cluster/site`.
- `evidence_hash` is the SHA-256 of the canonical JSON of the source row, source version, `checked_at` and the sorted evidence.
- `retry`: `{retry: true, cooldown_seconds: 300}` after a 429, and a short retry after a 5xx. A 404 is never retried.

## Sample (from `scripts/scraper/fixtures/verified_board_pipeline`, synthetic)

Counts: 7 rows, 6 companies, 1 duplicate (row 8 shares `acme-robotics.example` with row 2). Buckets: 4 supported
candidates, 1 custom (`<domain>/careers`), 1 unsupported (`ats:workable`). Results:

- row 2 `greenhouse:acmerobotics`: verified, 14 jobs.
- row 3 `lever:boltlabs`: unverified, `http_429_rate_limited_retry_later`.
- row 5 `ashby:societedemo`: verified, 1 job counted from the cached body.
- row 6 `workday:echosys/wd5/External`: unverified, `no_evidence_supplied`.

`wave_001.json` holds 2 records with cap 200.
