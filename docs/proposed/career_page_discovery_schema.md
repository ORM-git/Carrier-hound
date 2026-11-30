# Career-page discovery: schema (`career-page-discovery-v1`)

`scripts/scraper/career_page_discovery.py` is an offline discovery step for website-only companies, stacked on
#890 (`ats_discovery`). It reads explicit company rows and **caller-supplied** homepage snapshots, and writes review
files to `--out-dir`.

It never fetches anything. It writes no registry, workflow or database, it verifies nothing, and it builds no
adapter. It does not import #933 or #939. Their shapes are matched as files only. Every record has
`verification_status: unverified`.

```
python -m scripts.scraper.career_page_discovery --companies companies.json --snapshots snapshots.json \
    --out-dir out/ [--synonyms synonyms.json] [--batch-size 50] [--checkpoint out/checkpoint.json] [--max-batches N]
```

## Inputs

- **Company rows** (JSON list). Each row has `source_row` (a positive int, unique), `source_version`, `company_name`,
  `website_url` and `contract_version`, which must equal `career-page-discovery-input-v1`. A row that fails these
  checks becomes an `invalid` record; it does not stop the run.
- **Snapshots** (JSON list, at most one per `source_row`). Each has `source_row`, `original_url`, `final_url`,
  `http_status`, `fetched_at` (supplied by the caller; the clock is never read), `content_hash`
  (`sha256:<hex>` of the UTF-8 HTML) and `html`.
  - A snapshot is bound to a company by `source_row`, and its `original_url` must normalize to the company's
    `website_url`.
  - A hash mismatch, a missing field or a URL mismatch makes the record `invalid`.
  - A snapshot whose `source_row` matches no company is listed in `unmatched_snapshot_rows`.
- **Synonyms** (optional). `{version, terms[]}`. The default is `career-synonyms-v1`: careers, career, jobs,
  job openings, openings, vacancies, work with us. Terms are NFKC-normalized, casefolded, and compared as whole words.

## Evidence rules

- Links come from #890's `_LinkParser` URL attributes. Anchors (`a`, `area`) also capture their visible text nodes
  and their enclosing landmark (`nav`, `header`, `footer`, `main`, `aside`, or `body`). Image `alt`, logos, plain
  text, the company name and the domain are never evidence.
- **ATS:** any explicit URL attribute, including iframe or script embeds, classified by #890's `classify_link`
  (`ats_detect`):
  - `board` → a supported candidate (greenhouse, lever, ashby, smartrecruiters, workday)
  - `unsupported_board` → a known vendor with no connector
  - `lookalike`, `vendor_site` or `incomplete` → `rejected`
- **Career page:** an anchor whose text contains a synonym as whole words (with the company's own name removed
  first), or whose resolved URL path has a segment equal to a synonym (`-` and `_` count as spaces).
  - Not counted: a link to a site root, a link to a third-party job site (#890 `_SKIP_HOSTS`, such as LinkedIn,
    which goes to `rejected`), and a link to a file such as `.png` or `.pdf`.
- Relative hrefs resolve against `<base href>`, or else against the snapshot's `final_url`. The evidence record
  keeps `original_href`.
- **Destination key:** the board key for ATS links; `ats_detect.normalize_url` for pages (https, IDNA host, no
  `www.`, no fragment or tracking parameters, no trailing slash). Several links to one destination corroborate it
  (`evidence_count`). They do not create a conflict.

## Classification

| `classification` | When |
|---|---|
| `invalid` | bad company row; or a malformed snapshot, hash mismatch or URL mismatch |
| `unknown` | no snapshot (`no_snapshot_supplied`); non-2xx status (`snapshot_http_<status>`, the supplied status only and never a dead-site or dead-board claim); over the size or link cap; or no explicit link |
| `conflicting` | more than one distinct ATS board, or (with no ATS link) more than one distinct career page. All evidence is kept. |
| `ats_candidate` | exactly one supported ATS board |
| `unsupported` | exactly one unsupported-vendor board |
| `custom_career_page` | no ATS board and exactly one career-page destination |

## Files

| File | Contents |
|---|---|
| `discovery_report.json` | `contract_version`, `synonyms`, `complete`, `counts`, `unmatched_snapshot_rows`, `requests_made: 0`, `verified: 0`, `records[]` |
| `pipeline_rows.json` | #933 `verified_board_pipeline.detect` / `run_pipeline` rows: `source_row, source_version, company_name, website_url, known_ats_url`, plus `original_website_url, discovery_classification, discovery_contract_version, verification_status: unverified`. Includes only `ats_candidate`, `unsupported` and `custom_career_page`. For custom pages, `website_url` holds the careers URL because #933 derives a non-ATS pattern from `website_url`. The output is JSON because #933's CSV reader renumbers `source_row`. |
| `pattern_summary.json` | #933 `custom_pattern_report.json` shape (`groups[]: pattern, count, source_rows`), which #939 reads as `--custom-report`. Patterns use #933's `_pattern` rules (mirrored until #933 merges). There is no adapter flag. |
| `checkpoint.json` | `input_fingerprint` (rows, snapshot metadata and synonyms), `batch_size`, `next_index`, `completed_batches` (`cpd-<nnnn>-<sha10>`) and `records`. Resume with `--checkpoint`; a mismatched input is refused. |

Writing into `data/` or `.github/` is refused.

## Sample (`scripts/fixtures/career_page_discovery`, synthetic)

13 companies: 2 `ats_candidate` (Greenhouse, linked twice and corroborated; Workday iframe), 2 `custom_career_page`,
1 `unsupported` (`ats:workable`), 4 `unknown` (no snapshot; 429; a marketing page with an image, footer text,
mailto and a LinkedIn jobs link; a company named "Careers Inc"), 2 `conflicting` (Lever and Greenhouse; `/careers`
and `/jobs`) and 2 `invalid` (wrong input contract; hash mismatch).

Row 3, with a relative href and a redirected final URL:

```json
{
  "contract_version": "career-page-discovery-v1", "source_row": 3, "source_version": "export-2026-11-30",
  "company_name": "Bolt Labs", "original_website_url": "http://boltlabs.example", "synonyms_version": "career-synonyms-v1",
  "snapshot": {"original_url": "http://boltlabs.example", "final_url": "https://www.boltlabs.example/en/", "http_status": 200,
               "fetched_at": "2026-11-30T10:00:00Z", "content_hash": "sha256:fa340ab7…"},
  "classification": "custom_career_page", "reason": "one explicit careers link on a non-ATS page; unverified",
  "ats_candidates": [],
  "career_pages": [{"destination": "https://boltlabs.example/en/careers", "pattern": "<domain>/<other>", "evidence_count": 1,
    "evidence": [{"source": "a[href]", "original_href": "careers", "resolved_url": "https://www.boltlabs.example/en/careers",
                  "anchor_text": "Join the team", "context": "header", "snapshot_hash": "sha256:fa340ab7…",
                  "match": {"by": "url_path", "term": "careers"}}]}],
  "rejected": [], "verification_status": "unverified"
}
```

`pattern_summary.json` groups: `<domain>/<other>` ×1 (row 3), `<domain>/karriere` ×1 (row 8) and `ats:workable` ×1
(row 10).

**Compatibility, checked out of tree:** we fed `pipeline_rows.json` into #933's `run_pipeline` on a temporary merge
with #939's head `e18f9c96`. The result was buckets of 2 supported candidates, 2 custom and 1 unsupported, with
0 verified. #939's `analyze(custom_report=pattern_summary)` returned `custom_report_check.matches: true` with no
adapter candidates.

## Not done here

Live fetching of homepages, board verification, a company-match decision, any registry write, adapter build,
workflow change or country inference. All of these belong to #933 (verification), #943 (owner gates) and the owner.
