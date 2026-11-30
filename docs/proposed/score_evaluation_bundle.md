# Score/evaluation evidence bundle (rows 12, 43/60, 45, 59, 61, 62, 70, 75)

Module: `src/lib/eval/scoreEvaluationContracts.ts` (`score-eval-bundle-v1`). It is pure and unwired.

Every function returns `{ contractVersion, row, status, reason, value?, provenance }`:
- `status` is one of `present`, `unknown`, `conflicting` or `blocked`.
- `provenance` holds the inputs exactly as supplied.
- `blocked` is never reported as `present`.

| Row | Function | Inputs | Without evidence |
|---|---|---|---|
| 12 | `qualityClaimEvidence` | display scores, display label, optional label set | `blocked` with `qualityVerdict: not_measured`. Display equality is consistency only. |
| 61 | label set `mode` | `owner_judged`, `blind_rubric` or `synthetic` | `synthetic` → `harness_only`, never user quality |
| 59 | `coverageEvidence` | score, coverageRatio, inputConfidence | `unknown`. The score is passed through untouched. |
| 43/60 | `snapshotRevisionEvidence` | two snapshots (surface, id, job/profile, score, scorerVersion, inputRevision, scoredAt) | `unknown` |
| 62 | `rankingQualityEvidence` | ranked ids, scores, pool, label set | `blocked`. Metrics come from the existing `evaluateRanking` (#764). |
| 45/74 | `runtimeBudgetEvidence` | timing trace fixture, caller budget | `blocked` with no budget, `unknown` with a bad trace |
| 70 | `cursorOrderEvidence` | sortKeys, cursorKeys, records, observed pages | `unknown` |
| 75 | `driftAlertInputs` | row 75 drift records (#923 shape, as data), window | `blocked`. Nothing is sent. |

How each function decides:
- **Snapshot revision:** a changed revision marks the older snapshot stale, even when the score is equal. The same revision with a different score is `conflicting`.
- **Labels:** conflicting labels for one job and profile are `conflicting`, and every label is kept.
- **Timing:** uses the nearest-rank percentile from `observability/slo.ts`. This is not instrumentation.
- **Cursor:** `conflicting` if the leading sort key is missing from the cursor identity, or if a record is missing or returned twice.
- **Drift:** returns three separate inputs: scorer-version mismatch, drift window and judged evidence.

Still open:
- Real quality needs owner-judged or blind-rubric labels, and none exist yet.
- The row 75 runtime part waits on #923.
- Production timing waits on the backend timing lane.
- The leading-key gap in the live cursor has not been measured.
