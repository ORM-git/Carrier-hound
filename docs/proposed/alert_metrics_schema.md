# Alert metric calculators (row 82, metric half) — PROPOSED, DRY RUN ONLY

Module: `scripts/scraper/alert_metric_calculators.py` (`contractVersion` `alert-metrics-dry-run-v1`, top-level `status` `DRY_RUN_ONLY`).
It computes duplicate/repost rate, freshness-lag quantiles and country/occupation coverage from supplied files and a caller
clock, and writes two files to `--out-dir`. It decides no severity, fires nothing, routes nothing (that is #947's) and
delivers nothing. It has no apply path, network or database client, and no caller in any run path. A metric is never a
live alert, live baseline, delivery proof, production evidence or approval.

```
python -m scripts.scraper.alert_metric_calculators --seen <run1/seen_events.jsonl> [--seen ...] --jobs <jobs.json> \
  --expectations <expectations.json> --now 2026-12-01T06:00:00Z --out-dir <dir>
```

Contracts read: #970 `seen_events.jsonl` (merged), #971's board-identity rule (merged): `source_id` = `<provider>:<token>`,
lowercased and exact, so a neighbour board never matches. Downstream consumer: #947 `alert_routing_dry_run` (merged).
#973 / #977 are open Drafts. These calculators need no field from them, so they are not read.

## Inputs

| input | shape |
|---|---|
| `--seen` (repeatable) | #970 `seen_events.jsonl`. `provisional.source` + `provisional.jobKey` name the board; `payload.at` is the fetch-finished time |
| `--jobs` | `[{id, source, source_id, source_job_id, first_seen_at, posted_at, repost, country, occupation}]` (or `{jobs: [...]}`) |
| `--expectations` | `{contract_version:"alert-metrics-expectations-v1", sources:{"<provider>:<token>": {countries?:[..], occupations?:[..]}}}` |
| `--now` | the only clock |

## Metrics

**Duplicate / repost rate** (per board, latest fetch = the max `at` among that board's seen events):
- `duplicates`: keys whose job row has `first_seen_at` before that fetch. `duplicateUnknown`: keys whose matching row(s) lack `first_seen_at`.
- `explicitReposts`: keys with a row where `repost` is literally `true`. `repostUnknown`: no row, or any row whose `repost` is missing, null or non-boolean.
  Unknown is never counted as a repost.
- `duplicateRate`, `repostRate`, `duplicateOrRepostRate` are all over **all** seen keys of that fetch, so unknowns sit in the
  denominator and never in a numerator. The metric record's `value` is `duplicateOrRepostRate`.
- A key with no job row is new: it is neither a duplicate nor unknown-duplicate, and its repost status is unknown.

**Freshness lag** (per board): lag = the first `at` that saw the key minus the job's `posted_at`, in hours.
- `unknownLag`: no job row, or missing or conflicting `posted_at`. It is never clamped to zero and never in the quantiles.
- `invalidLag`: posted after it was first seen, or first seen after the caller clock.
- Quantiles p50/p90/p99 use **nearest rank**: the ceil(p/100·n)-th smallest value (no interpolation). With no measured lag they are null.
  The record's `value` is p90.

**Coverage** (per board, counted from job rows whose `source_id` and `source` match the board):
- For each dimension (`countries`, `occupations`): `measured` holds a count for every **expected** value, which may be a real 0.
  `unmeasured` holds counts for values with no expectation entry. `unknown` counts rows with a null or empty field.
- A board or dimension missing from the matrix is wholly unmeasured: no metric record and never zero coverage.
- One metric record per measured (board, value), with kind `coverage_gap_country` / `coverage_gap_occupation` and `value` = the count.

## Proposed thresholds (PROPOSAL, not policy; echoed on every record, never compared)

| kind | threshold | meaning |
|---|---|---|
| `duplicate_repost_rate` | 0.3 | max share of latest-fetch seen keys that are duplicates or explicit reposts |
| `freshness_lag` | 48 | max p90 hours from posted_at to first seen fetch |
| `coverage_gap_country` | 1 | min jobs per expected country |
| `coverage_gap_occupation` | 1 | min jobs per expected occupation |

0.3 and 48 are the values #946's fixtures carry, kept for continuity. **Open owner decision:** with "duplicate = seen key
already known", a healthy board that has not changed scores near 1.0, because every re-fetch sees known jobs. A 0.3 maximum
therefore does not fit this definition. Either the threshold or the definition (for example, duplicates among *new* arrivals
only) must change before anything fires on it.

## Output 1: `alert_metrics_bundle.json`

```
{contractVersion:"alert-metrics-dry-run-v1", status:"DRY_RUN_ONLY", mode:"dry_run", now,
 evidenceBasis:"fixture-derived; not production evidence",
 liveAlert:false, liveBaseline:false, fired:false, routed:false, sent:false, deliveryProof:false,
 approvalEvidence:false, productionEvidence:false,
 thresholds:{<kind>:{value, meaning, status:"PROPOSAL"}},
 perSource:{"<provider>:<token>": {duplicateRepost?, freshness?, coverage}},
 metrics:[MetricRecord]}
duplicateRepost {fetchAt, seenKeys, duplicates, duplicateUnknown, explicitReposts, repostUnknown, duplicateRate, repostRate, duplicateOrRepostRate}
freshness       {measured, unknownLag, invalidLag, lagHours:{p50,p90,p99}, method:"nearest-rank"}
coverage        {jobs, countries:{measured, unmeasured, unknown}, occupations:{measured, unmeasured, unknown}}
```

`MetricRecord` uses **#946's alert-record key set**, so #947 reads it unchanged:
```
{alert_id:"am-<sha12>", kind, severity:null, reason, source_identity:{board_key, provider, token, shard_id:null, source_row:null},
 evidence_hash:<sha256 of the per-source detail>, event_evidence_hash:null, value, threshold, would_notify:null, sent:false}
```
`severity: null` and `would_notify: null` mean no firing decision. Wrapped as a #946 alerts file and passed through #947's
`route()`, every metric record is classed `blocked` (unmapped severity), with zero payload drafts and `alerts_sent: false`.
A tested fixture run proves this. An owner-approved severity step, which does not exist, would be the only thing between
these records and routing.

## Output 2: `alert_metrics_summary.md`

A table of every metric record (board, kind, value, proposed threshold, reason). It is headed DRY_RUN_ONLY and says nothing fired, routed or was sent.

## Sample (fixtures `scripts/scraper/fixtures/alert_metrics/`, SYNTHETIC jobs + expectations, `--now 2026-12-01T06:00:00Z`)

The seen exports are #970's own `emit` output (a test regenerates them): r1 00:00 Greenhouse acme-11/12 and SmartRecruiters
a1–a3; r2 04:00 Greenhouse acme-11..14, SmartRecruiters a1–a3 and Ashby x1.

| source | kind | value | proposed threshold | reason |
|---|---|---|---|---|
| ashby:acme | duplicate_repost_rate | 0.0 | 0.3 | duplicate_or_repost share of 1 keys in fetch 2026-12-01T04:01:00Z (0 duplicate-unknown, 1 repost-unknown) |
| ashby:acme | freshness_lag | None | 48 | p90 lag hours over 0 jobs (1 unknown, 0 invalid) |
| greenhouse:acme | coverage_gap_country | 0 | 1 | jobs for expected country DE |
| greenhouse:acme | coverage_gap_country | 1 | 1 | jobs for expected country IN |
| greenhouse:acme | coverage_gap_country | 2 | 1 | jobs for expected country US |
| greenhouse:acme | coverage_gap_occupation | 2 | 1 | jobs for expected occupation engineering |
| greenhouse:acme | duplicate_repost_rate | 0.75 | 0.3 | duplicate_or_repost share of 4 keys in fetch 2026-12-01T04:01:00Z (0 duplicate-unknown, 2 repost-unknown) |
| greenhouse:acme | freshness_lag | 12.0 | 48 | p90 lag hours over 3 jobs (1 unknown, 0 invalid) |
| lever:acme | coverage_gap_country | 0 | 1 | jobs for expected country US |
| lever:acme | coverage_gap_occupation | 0 | 1 | jobs for expected occupation engineering |
| smartrecruiters:acme | coverage_gap_country | 3 | 1 | jobs for expected country US |
| smartrecruiters:acme | duplicate_repost_rate | 0.6667 | 0.3 | duplicate_or_repost share of 3 keys in fetch 2026-12-01T04:01:00Z (1 duplicate-unknown, 1 repost-unknown) |
| smartrecruiters:acme | freshness_lag | 48.0 | 48 | p90 lag hours over 2 jobs (0 unknown, 1 invalid) |

```json
"greenhouse:acme": {"coverage":{"countries":{"measured":{"DE":0,"IN":1,"US":2},"unknown":1,"unmeasured":{}},"jobs":4,
  "occupations":{"measured":{"engineering":2},"unknown":0,"unmeasured":{"design":1,"sales":1}}},
 "duplicateRepost":{"duplicateOrRepostRate":0.75,"duplicateRate":0.5,"duplicateUnknown":0,"duplicates":2,"explicitReposts":1,
  "fetchAt":"2026-12-01T04:01:00Z","repostRate":0.25,"repostUnknown":2,"seenKeys":4},
 "freshness":{"invalidLag":0,"lagHours":{"p50":3.0,"p90":12.0,"p99":12.0},"measured":3,"method":"nearest-rank","unknownLag":1}}
```
```json
{"alert_id":"am-fe964e522b79","event_evidence_hash":null,"evidence_hash":"6eb8aa39…","kind":"freshness_lag",
 "reason":"p90 lag hours over 0 jobs (1 unknown, 0 invalid)","sent":false,"severity":null,
 "source_identity":{"board_key":"ashby:acme","provider":"ashby","shard_id":null,"source_row":null,"token":"acme"},
 "threshold":48,"value":null,"would_notify":null}
```
`greenhouse:acme-labs` carries `acme-13` with `repost: true` in the jobs fixture. It never leaks into `greenhouse:acme`. Ashby
and smartrecruiters occupations have no expectation entry, so they produce no coverage record.

## Still open (PROPOSAL)

1. The owner sets the real thresholds and resolves the duplicate-definition question above.
2. Live baselines come from real seen exports and a real jobs export (redacted). Fixture metrics are not baselines.
3. A severity decision step (metric + approved threshold → severity) is needed before #947 can route these records. It belongs to an owner-gated change, not here.
4. Delivery stays #943 owner gate `alert_delivery`.
5. `shard_id` / `source_row` are null because the inputs do not carry them. If routing groups by shard, a later join must supply them.
