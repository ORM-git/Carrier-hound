# Fetch-stats aggregator (row 81 prerequisite) — PROPOSED, OFFLINE

Module: `scripts/scraper/fetch_stats_aggregator.py` (`contractVersion` `fetch-stats-offline-v1`, top-level `status` `OFFLINE_ONLY`).
Dry run is the only mode. It reads a directory of #970 emitted runs plus a capability registry file, writes two files to
`--out-dir`, and has no apply path, network or DB client, and no caller in `run_ingestion.py`, `fetchers.py` or any run path.
Every number is **fixture-derived**. A bundle is never live persistence, scheduling input, expiry input, a cadence
recommendation, production evidence or owner approval.

```
python -m scripts.scraper.fetch_stats_aggregator --evidence-dir <runs/> --now 2026-12-01T06:00:00Z \
  [--capabilities <provider_capabilities.json>] --out-dir <dir>
```

Producer contract: #970 `offline_fetch_evidence.py` (`python-fetch-evidence-offline-v1`, merged to main as `7fc1a0b3`),
doc `docs/proposed/python_fetch_evidence_schema.md`. The source key mirrors #971's `canonical_source_id`
(`<provider>:<token>`, lowercased). #971 is an open Draft, so it is not imported; an integration test runs only where
it is importable. #962's `fetch_evidence.py` is never imported.

## Input

Every folder under `--evidence-dir` holding a `job_fetch_evidence.jsonl` is one run (one #970 `emit`). Runs are read in
sorted folder-name order (relative path). `seen_events.jsonl` and `job_seen_set_summaries.jsonl` beside it are joined by
`provisional.fetchRef`. `--now` is the only clock; the system clock is never read.

## Rules

- **Complete** = `payload.completeness.complete` **and** reason `all_pages_ok_total_matches` (row 80's gate).
  Ashby/Lever rows say `complete: true, reason: single_response_source` and count as **incomplete** here.
- **Chain break**: a run after a source's first fetch with no fetch for it (`missing_window`), a window that starts before
  the previous one (`out_of_order_window`), or one that starts before the previous finished or at the same start
  (`overlapping_window`). Breaks are never interpolated. They end the complete streak and split seen-count deltas.
- **Seen count** of a fetch = number of seen events with its `fetchRef`. The trend uses complete fetches only.
  Deltas exist only between two adjacent complete fetches with no break or incomplete fetch between them.
- **Duration** = `finishedAt - startedAt` per fetch. **Bytes**: not available, because the #970 payload has no byte field.
- **Age** = `now - finishedAt` of the latest complete fetch. A fetch that finishes after `now` withholds age (null) and warns.
- Identical inputs and `--now` give byte-identical output (sorted keys, sorted warnings, no wall clock).

## Output 1: `fetch_stats_bundle.json`

```
{contractVersion, status:"OFFLINE_ONLY", mode:"dry_run", evidenceBasis:"fixture-derived; not production evidence",
 now, producerContract, capabilityRegistryFile, runs:[<run folder>],
 livePersistence:false, schedulingInput:false, expiryInput:false, cadenceRecommendation:false,
 approvalEvidence:false, productionEvidence:false,
 sources: {"<provider>:<token>": SourceStats}, dataQualityWarnings:[Warning], capabilityRegistry: Registry}
```

`SourceStats`:
```
{source, board, evidenceBasis, fetchCount, completeCount, incompleteCount, currentCompleteStreak,
 completenessReasons: {<reason>: n},
 seenCount: {count, min, max, latest, basis:"provider-proven complete fetches only",
             consecutiveCompleteDeltas:[{from:<fetchRef>, to:<fetchRef>, delta}]},
 durationSeconds: {count, min, max, mean, latest},
 bytes: {available:false, reason},
 lastCompleteFetch: null | {fetchRef, finishedAt, ageSeconds|null}}
```

`Warning`: `{kind, source|null, run|null, window:"<start>..<end>"|null, detail}`. Kinds: `missing_window`,
`out_of_order_window`, `overlapping_window`, `fetch_after_now`, `summary_missing`, `seen_count_mismatch`,
`missing_file`, `orphan_seen_events`, `invalid_identity` (row skipped and named).

`Registry` (echo): `{registryVersion, providers: {<provider>: {conditionalGet, conditionalHeaders, sourceNote, declared}}}`.
It covers every provider in the file, in #970's `PROVIDERS` and in the evidence.

## Output 2: `fetch_stats_summary.md`

A table per source, the warnings and the capability lines, headed `OFFLINE_ONLY` and "fixture-derived".

## Provider capability registry

File: `scripts/scraper/fixtures/fetch_stats/provider_capabilities.json`, `registryVersion` `provider-capabilities-v1`.
`{registryVersion, providers: {<provider>: {conditionalGet: etag|last_modified|none|unknown, sourceNote}}}`.

- Support comes only from a supplied note. A value other than `unknown` without a `sourceNote` refuses the file, and so
  does a value outside the enum. Nothing is probed.
- A provider missing from the file is `unknown` (`declared: false`, `sourceNote: null`).
- `unknown` and `none` serialize as `conditionalHeaders: "never send conditional headers"`. `etag` / `last_modified`
  say the header *may* be sent; no sender exists in this module.
- The shipped file declares **all six providers `unknown`**. No capability note was supplied, and
  `row81_conditional_get_reconcile.md` lists provider support as unverified. The ETag round-trip test uses a SYNTHETIC note.
- This registry does not feed `conditional_state.py` or any fetcher.

## Sample (fixture runs `scripts/scraper/fixtures/fetch_stats/runs/r01..r05`, `--now 2026-12-01T06:00:00Z`)

The runs are #970's own `emit` output (a test regenerates them and fails if they are stale): one hour apart, one minute
long. Greenhouse r01 2 jobs, r02 3, r03 count mismatch, r04 3, r05 2. SmartRecruiters complete in r01/r02/r04, absent
from r03, page error in r05. Ashby, Lever and Workable are in every run.

| source | fetches | complete | incomplete | streak | reasons | seen latest | last complete age (s) |
|---|---|---|---|---|---|---|---|
| ashby:acme | 5 | 0 | 5 | 0 | single_response_source=5 | None | None |
| greenhouse:acme | 5 | 4 | 1 | 2 | all_pages_ok_total_matches=4, total_mismatch=1 | 2 | 7140.0 |
| lever:acme | 5 | 0 | 5 | 0 | single_response_source=5 | None | None |
| smartrecruiters:acme | 4 | 3 | 1 | 0 | all_pages_ok_total_matches=3, page_error=1 | 3 | 10740.0 |
| workable:acme | 5 | 0 | 5 | 0 | total_unknown=5 | None | None |

```json
{"kind":"missing_window","source":"smartrecruiters:acme","run":"r03","window":"2026-12-01T02:00:00Z..2026-12-01T02:01:00Z",
 "detail":"smartrecruiters:acme has no fetch in run r03; stats are not interpolated across it"}
```
```json
"greenhouse:acme": {"board":"acme","bytes":{"available":false,"reason":"the #970 fetch-evidence payload carries no byte counts"},
 "completeCount":4,"completenessReasons":{"all_pages_ok_total_matches":4,"total_mismatch":1},"currentCompleteStreak":2,
 "durationSeconds":{"count":5,"latest":60.0,"max":60.0,"mean":60.0,"min":60.0},"evidenceBasis":"fixture-derived; not production evidence",
 "fetchCount":5,"incompleteCount":1,
 "lastCompleteFetch":{"ageSeconds":7140.0,"fetchRef":"pyfe:41658996e0d6972e","finishedAt":"2026-12-01T04:01:00Z"},
 "seenCount":{"basis":"provider-proven complete fetches only","count":4,"latest":2,"max":3,"min":2,
  "consecutiveCompleteDeltas":[{"delta":1,"from":"pyfe:c565c7246d0e4780","to":"pyfe:d5d2d7339fd2e631"},
                               {"delta":-1,"from":"pyfe:87b76dad6bfcdaf2","to":"pyfe:41658996e0d6972e"}]},
 "source":"greenhouse"}
```
```json
"greenhouse": {"conditionalGet":"unknown","conditionalHeaders":"never send conditional headers","declared":true,
 "sourceNote":"no supplied note; docs/proposed/row81_conditional_get_reconcile.md lists provider ETag/Last-Modified support as unverified"}
```

## What row 81 still needs — PROPOSAL

1. Real fetch history, owner-supplied and redacted, in this input layout. Fixture stats prove the arithmetic, not production behaviour.
2. Provider capability notes from provider docs, entered as `sourceNote`s. Until then every provider stays `unknown`.
3. A byte-count field in the evidence producer, if byte stats are wanted. That is a #970 contract change, not this module's.
4. The adaptive-cadence policy itself (thresholds, what a streak or delta means for cadence) and its review. Nothing here recommends a cadence.
5. The 304 / expiry-skip handling the row 81 reconcile note describes. It belongs to the fetch path, not to stats.
