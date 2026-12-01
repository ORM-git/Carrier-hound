# Python fetch-evidence emission (row 78, Python half) — PROPOSED, OFFLINE

Module: `scripts/scraper/offline_fetch_evidence.py` (`contractVersion` `python-fetch-evidence-offline-v1`).
Dry run is the only mode. It reads supplied fixture pages, writes four files to `--out-dir`, and has no
apply path, no network or DB client, and no caller in `run_ingestion.py`.

```
python -m scripts.scraper.offline_fetch_evidence --fixture <f.json> [--fixture ...] \
  --started-at 2026-12-01T00:00:00Z --finished-at 2026-12-01T00:01:00Z --out-dir <dir>
```

Output: `job_fetch_evidence.jsonl`, `seen_events.jsonl`, `job_seen_set_summaries.jsonl`, `manifest.json`
(`livePersistence`, `expiryInput`, `approvalEvidence` all `false`). Each JSONL row is
`{"payload": <exact RPC payload>, "provisional": {...}}`. `payload` is field-for-field the TS lane shape.
`provisional` holds what the DB has not produced yet. It is never sent to an RPC.

Reference shapes: row35-ingest-hook/row80-consumer commit `065310447214bae618df94caffd1b26c2cb38383`,
tree `90c4e9c03a35d2bad2043d26fa3f6bcb014bf51f` (unpublished), plus staged migrations 20261201d/f/h (NOT APPLIED).
They are pinned in `scripts/scraper/fixtures/fetch_evidence/expected_shapes.json`. If that tree changes, these shapes are stale.

## 1. job_fetch_evidence (`record_job_fetch_evidence(p)`, migration d)

| payload field | column | Python source |
|---|---|---|
| version | version | `fetch-evidence-v1` |
| source | source | provider (`greenhouse`, `smartrecruiters`, ...) |
| board | board | board token (TS uses `source.target`) |
| pipeline | pipeline | `python` |
| schemaMappingVersion | schema_mapping_version | `py-ingest-map-v1` (bump when fetchers.py extraction changes) |
| startedAt / finishedAt | started_at / finished_at | caller-supplied, finished >= started enforced |
| pages[] {index,status,httpStatus,jobsReturned} | pages | one per fixture page; 2xx→ok, 429→rate_limited, else error; malformed body→error |
| reportedTotal | reported_total | Greenhouse `meta.total`, SmartRecruiters `totalFound` (page 0); otherwise null |
| mappedJobs | mapped_jobs | items passing the same required-field filter fetchers.py applies |
| completeness {complete,reason} | complete, completeness_reason | line-for-line port of `evaluateBoardCompleteness` |

The only Python-side tightening: when a fixture declares `expectedPageCount` and a planned page is absent, the
reason becomes `page_gap`, unless a page already failed. This can only turn complete into incomplete.
`provisional`: `fetchRef` (sha256 of the payload; the real `id` is DB-generated), `contractVersion`,
`evidenceClass` (`provider_proven_total` | `single_response_source` | `unknown_unsampled`), `boardUrl`,
`sourceRow`, and `reasonDetail` (names the failing or missing page, or the count mismatch).

Sample (SmartRecruiters, 2 pages):
```json
{"payload":{"board":"acme","completeness":{"complete":true,"reason":"all_pages_ok_total_matches"},"finishedAt":"2026-12-01T00:01:00Z","mappedJobs":3,"pages":[{"httpStatus":200,"index":0,"jobsReturned":2,"status":"ok"},{"httpStatus":200,"index":1,"jobsReturned":1,"status":"ok"}],"pipeline":"python","reportedTotal":3,"schemaMappingVersion":"py-ingest-map-v1","source":"smartrecruiters","startedAt":"2026-12-01T00:00:00Z","version":"fetch-evidence-v1"},"provisional":{"boardUrl":"https://api.smartrecruiters.com/v1/companies/acme/postings","contractVersion":"python-fetch-evidence-offline-v1","evidenceClass":"provider_proven_total","fetchRef":"pyfe:faa67c7e1c6dcf1d","reasonDetail":[],"sourceRow":"company_seeds.json#smartrecruiters:acme"}}
```

## 2. Seen events (`job_lifecycle_events` kind `seen`, migrations f + h)

Payload = the stored row in camelCase: `{version:"lifecycle-events-v1", jobId, kind:"seen", at, evidenceFetchIds, fetchId, actor:null, note:null}`.
`jobId` and `fetchId` are **null**. Offline fixtures have only `(source, source_job_id)`, and no UUIDs are invented.
`provisional.{source, jobKey, fetchRef}` carries the key, with `jobKey` = the fetchers.py `source_job_id` format.
A later step maps the key to `jobs.id` (exact `(source, source_job_id)` match, exactly one id; otherwise unattributed)
and calls `record_job_seen_batch({fetchId, at, jobIds})` in batches of at most 500. `at` = `finishedAt`.
Seen events are emitted only when `completeness.complete` is true, because the seen-batch RPC raises otherwise.

```json
{"payload":{"actor":null,"at":"2026-12-01T00:01:00Z","evidenceFetchIds":[],"fetchId":null,"jobId":null,"kind":"seen","note":null,"version":"lifecycle-events-v1"},"provisional":{"fetchRef":"pyfe:faa67c7e1c6dcf1d","jobKey":"acme:a1","source":"smartrecruiters"}}
```

## 3. job_seen_set_summaries (`record_job_seen_set_summary(p)`, migration h)

Payload: `{fetchId:null, requested, unattributed, skippedCap, skippedNoEvidence, inserted, duplicate, rejected, failed}`.
`seen_events_persisted`, `seen_set_complete` and `completeness_reason` are **not** payload fields. The DB computes the first two,
and the third lives on the evidence row. They appear only under `provisional` as a labelled **projection**, which
assumes every key resolves 1:1 and the DB rejects nothing:
`seenEventsPersisted`, `seenSetComplete`, `dbFormulaWouldSay`, `completenessReasonCopy` (copied from evidence).

`seenSetComplete` = migration h formula (evidence.complete, all skip/reject/fail/unattributed counts 0, persisted = mapped_jobs)
**and** reason = `all_pages_ok_total_matches`, which is the row 80 consumer's gate.

```json
{"payload":{"duplicate":0,"failed":0,"fetchId":null,"inserted":1,"rejected":0,"requested":1,"skippedCap":0,"skippedNoEvidence":0,"unattributed":0},"provisional":{"completenessReasonCopy":"single_response_source","dbFormulaWouldSay":true,"fetchRef":"pyfe:af66fa48ebcfe743","inputDuplicates":0,"projection":"assumes every jobKey resolves to exactly one jobs.id and no DB rejects","seenEventsPersisted":1,"seenSetComplete":false,"version":"seen-set-summary-v1"}}
```

## Provider evidence (no policy call made)

| provider | evidenceClass | outcome on all-200 fixtures |
|---|---|---|
| greenhouse, smartrecruiters | provider_proven_total | complete only on `all_pages_ok_total_matches` |
| ashby, lever | single_response_source | evidence mirrors TS (`complete:true, reason:single_response_source`); projected `seenSetComplete` false |
| workable, recruitee | unknown_unsampled | `total_unknown`, incomplete, no seen events |

Workable and Recruitee have no Python fetcher and no sampled response. Their key fields (`shortcode`, `id`) are placeholders until owner samples exist.

## Owner decisions / divergences found

1. **Migration h formula vs row 80 gate.** For Ashby/Lever the TS evaluator says `complete:true`, so h's DB-computed
   `seen_set_complete` would be **true** (`dbFormulaWouldSay`). Only the row 80 consumer's reason check keeps them out of expiry.
   Decide whether h should also require `completeness_reason = 'all_pages_ok_total_matches'`.
2. **Board identity.** Evidence `board` = token (TS `source.target`). The row 80 consumer matches `jobs.source_id`, which
   Python writes as `<provider>:<token>`. Confirm the join on both pipelines.
3. **Overlap with open PR #962**, which adds `scripts/scraper/fetch_evidence.py` and wires it into `run_ingestion.py`. This module
   is deliberately separate and unwired. Pick one before either is wired. Both use `py-ingest-map-v1`.
4. Key→`jobs.id` resolution and the real RPC calls are a later, owner-gated step. Nothing here is apply-ready.
