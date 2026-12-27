# Adaptive-cadence policy simulator (row 81, offline half) — PROPOSED, DRY RUN ONLY

Module: `scripts/scraper/cadence_policy_simulator.py` (`contractVersion` `cadence-policy-dry-run-v1`, top-level `status` `DRY_RUN_ONLY`).
It reads a #973 stats bundle, a supplied current-cadence config and a caller clock, and writes two files to `--out-dir`.
It has no apply path, network, database, HTTP or header code, cron or workflow edit, and no caller in any run path.
**Every output is a PROPOSAL that needs owner approval.** None of it is a schedule change, live persistence, expiry
input, production evidence or approval.

```
python -m scripts.scraper.cadence_policy_simulator --stats <fetch_stats_bundle.json> --cadence <current_cadence.json> \
  --now 2026-12-01T06:00:00Z --out-dir <dir>
```

Producer contract: #973 `fetch_stats_aggregator.py` / `docs/proposed/fetch_stats_schema.md` (`fetch-stats-offline-v1`).
**#973 is an open Draft.** It was read from `feat/fetch-stats-aggregator` @ `8fac2caf` and is not imported. The bundle is
read as JSON, and any other `contractVersion` or a status other than `OFFLINE_ONLY` is refused. #970's `PROVIDERS` is
imported read-only to classify providers.

## Proposed constants (PROPOSAL, not policy; the owner sets the real values)

| constant | value | meaning |
|---|---|---|
| `FLOOR_MINUTES` | 60 | never propose fetching more often than hourly |
| `CAP_MINUTES` | 1440 | never propose fetching less often than daily |
| `MIN_COMPLETE_HISTORY` (N) | 6 | needed both as total complete fetches and as the current unbroken complete streak |
| `STEP_FACTOR` | 2 | one proposal halves or doubles the interval, then clamps to the bounds |
| `CHURN_SHARE` | 0.5 | share of recent non-zero seen-count deltas that proposes fetching more often |
| `STALE_INTERVALS` | 2 | a last complete fetch older than this many current intervals means hold |

N=6 means at least five consecutive deltas are judged. That is one or more days of history at 4-hourly or slower cadence.

## Current cadence config (supplied, no defaults)

`{configVersion, sources: {"<provider>:<token>": {intervalMinutes: positive int}}}`. A source that is in the stats bundle
but missing from the config raises `CadenceConfigError("missing_current_cadence", <keys>)`. A bad value raises
`invalid_current_cadence`, and a malformed file raises `invalid_cadence_config`. No interval is ever guessed.

## Decision order per source

1. **Vetoes** (all are collected; any veto means `hold`, confidence `none`):
   `unknown_provider` (not in #970 `PROVIDERS`, unsampled Workable/Recruitee, or no provider total) ·
   `single_response_source` (Ashby/Lever) · `short_history` (completeCount < N) · `incomplete_streak` (currentCompleteStreak < N,
   including 0 after an incomplete latest fetch) · `data_quality_warning` (any #973 warning naming the source) ·
   `bundle_data_quality_warning` (any warning with no source, such as `missing_file`; vetoes every source) ·
   `evidence_after_now` (last complete fetch finishes after the caller clock).
2. Current interval outside [floor, cap] → `hold` (the owner fixes it; the simulator never "corrects" it).
3. Last complete fetch older than `STALE_INTERVALS` × current interval, measured on the caller clock → `hold`.
4. Last N−1 consecutive complete seen-count deltas (from #973; gaps and incomplete fetches already break that chain):
   all zero → `decrease_cadence` (interval × 2, capped). Share non-zero ≥ 0.5 → `increase_cadence` (interval ÷ 2, floored).
   Otherwise `hold` (mixed signal). A proposal that the bound leaves unchanged becomes `hold` ("already at the cap/floor").
5. Confidence: `high` when the streak is ≥ 2N, `medium` when it is ≥ N, `none` for every hold.

`increase_cadence` = fetch more often (shorter interval). `decrease_cadence` = fetch less often (longer interval).

## Output 1: `cadence_policy_bundle.json`

```
{contractVersion:"cadence-policy-dry-run-v1", status:"DRY_RUN_ONLY", mode:"dry_run", now, statsContract, statsNow,
 cadenceConfigVersion, applied:false, scheduleChange:false, livePersistence:false, expiryInput:false,
 approvalEvidence:false, productionEvidence:false,
 bounds:{status:"PROPOSAL", floorMinutes, capMinutes, minCompleteHistory, stepFactor, churnShare, staleIntervals},
 proposals:{"<provider>:<token>": Proposal}, vetoed:[<key>], conditionalGet:{<provider>: ConditionalGetRecord}}
```
`Proposal`:
```
{source, board, status:"PROPOSAL", requiresOwnerApproval:true, action: increase_cadence|hold|decrease_cadence,
 currentIntervalMinutes, proposedIntervalMinutes, reason, confidence: high|medium|none, vetoes:[Veto],
 drivingStats:{completeCount, currentCompleteStreak, completenessReasons, recentSeenDeltas, lastCompleteAgeSeconds, dataQualityWarnings}}
```
`Veto`: `{code, detail}` with the codes listed above.

`ConditionalGetRecord`: `{status:"PROPOSAL", conditionalGet, wouldSendConditionalHeaders, sourceNote, declared}`.
`wouldSendConditionalHeaders` is true only for a **declared** `etag` / `last_modified` entry **with a sourceNote**.
`unknown` and `none` are always false. A value outside the enum is refused. This is a decision record only: no header is
built and nothing is sent.

## Output 2: `cadence_policy_summary.md`

One table row per source, followed by the conditional-GET lines. It is headed `DRY_RUN_ONLY` and says nothing was applied or scheduled.

## Sample: `fixtures/cadence_policy/stats_bundle_synthetic.json` (SYNTHETIC) + `current_cadence.json`, `--now 2026-12-01T06:00:00Z`

| source | action | current (min) | proposed (min) | confidence | reason |
|---|---|---|---|---|---|
| ashby:acme | hold | 360 | 360 | none | veto: single_response_source, short_history, incomplete_streak |
| greenhouse:atcap | hold | 1440 | 1440 | none | already at the cap; seen count unchanged across the last 5 consecutive complete fetches |
| greenhouse:broken | hold | 360 | 360 | none | veto: incomplete_streak |
| greenhouse:short | hold | 360 | 360 | none | veto: short_history, incomplete_streak |
| greenhouse:stable | decrease_cadence | 360 | 720 | high | seen count unchanged across the last 5 consecutive complete fetches |
| greenhouse:stale | hold | 120 | 120 | none | last complete fetch is 35940s old, more than 2 current intervals |
| greenhouse:warned | hold | 360 | 360 | none | veto: data_quality_warning |
| smartrecruiters:churn | increase_cadence | 90 | 60 | medium | seen count changed in 80% of the last 5 consecutive complete fetches |
| smartrecruiters:mixed | hold | 360 | 360 | none | mixed signal: seen count changed in 20% of the last 5 fetches |
| workable:acme | hold | 360 | 360 | none | veto: unknown_provider, short_history, incomplete_streak |

```json
"greenhouse:stable": {"action":"decrease_cadence","board":"stable","confidence":"high","currentIntervalMinutes":360,
 "drivingStats":{"completeCount":12,"completenessReasons":{"all_pages_ok_total_matches":12},"currentCompleteStreak":12,
  "dataQualityWarnings":0,"lastCompleteAgeSeconds":3540.0,"recentSeenDeltas":[0,0,0,0,0]},
 "proposedIntervalMinutes":720,"reason":"seen count unchanged across the last 5 consecutive complete fetches",
 "requiresOwnerApproval":true,"source":"greenhouse","status":"PROPOSAL","vetoes":[]}
"greenhouse:warned": {..., "action":"hold","confidence":"none","reason":"veto: data_quality_warning",
 "vetoes":[{"code":"data_quality_warning","detail":"missing_window"}]}
```
Conditional-GET records (the capability notes are SYNTHETIC): greenhouse `etag` → true, lever `last_modified` → true,
smartrecruiters `none` → false, ashby/recruitee/workable `unknown` → false.

On #973's real sample bundle (`stats_bundle_973_sample.json`, five fixture runs), every source holds (history < N), and
every conditional-GET record is false, because #973's shipped registry is all `unknown`.

## Still open before anything is live (PROPOSAL)

1. Owner approval of the bounds, N and the step and churn rules above, or replacement values.
2. Real fetch history through #973. A synthetic bundle proves the rules, not production behaviour.
3. Provider capability notes from provider docs, entered into #973's registry with a `sourceNote`.
4. A separate, reviewed change to actually schedule anything (cron/workflow) and to send validators, plus the 304 / expiry-skip
   handling from the row 81 reconcile note. None of it is here.
