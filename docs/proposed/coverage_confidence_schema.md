# Coverage-confidence exposure contract (row 59, offline half) — proposed, unwired

Contract: `coverage-confidence-exposure-v1` in `src/lib/checklist/coverageConfidenceExposure.ts`. It imports nothing.
Every payload and output carries `label: "coverage_derived_not_calibrated"`, `claim: "contract_only"` and
`evidenceBasis: "fixture-derived"`. Nothing here is wired, and nothing is surfaced by default.

**Source, read-only and unchanged:** `computeRankingInputCoverage` in `src/lib/matcher/scoring.ts` (#785). Its weights
are fit 0.45, location 0.2, recency 0.2 and salary 0.15. `coverageRatio` is the weight share of factors with status
`used-real-data`, to 4 decimal places. Its bands are `high >= 0.8`, `medium >= 0.45`, else `low`. The module copies the
band values without importing them, and a test pins them to the real constants.

**Related, unchanged:** #934's `coverageEvidence` and #974's `coverageConfidence` (on main). The latter computes its
own field-presence ratio. This contract covers only how the real #785 report would be exposed.

## What the bands mean (the only place this is defined)

<!-- HONESTY:BEGIN -->
- **They mean:** how much of the ranking formula had real input data for this job and person. High means the
  inputs worth at least 0.8 of the weight were present. It is a statement about input coverage.
- **They do not mean:** accuracy, quality, relevance, a probability of a good match, or any calibrated confidence. They
  are not calibrated against judged or measured data. That work is the row 61/62 owner gate.
- **Banned wording:** in any payload, UI copy, doc or module string, never describe a band or ratio as accuracy,
  quality, precision, probability, calibrated, measured or verified live. The only allowed phrasing is coverage of
  inputs, with the `coverage_derived_not_calibrated` label next to it.
<!-- HONESTY:END -->

## Exposure payload schema

```ts
CoverageExposurePayload = {
  contractVersion: "coverage-confidence-exposure-v1",
  jobId: string,
  coverageRatio: number,                       // 0-1, 4 dp, exactly the #785 output
  inputConfidence: "high" | "medium" | "low",  // exactly the #785 output; must equal bandFor(coverageRatio)
  factors: Record<"fitScore" | "locationRemoteFit" | "recency" | "salaryListed",
                  "used-real-data" | "used-neutral-fallback" | "used-unusable-input" | "binary-absent">,  // internal only
  label: "coverage_derived_not_calibrated",
  claim: "contract_only",
  evidenceBasis: "fixture-derived",
}
toExposurePayload(jobId, report) / encodePayload(p) / decodePayload(raw)
// decode: missing label or bad shape -> unknown; band disagreeing with ratio -> conflicting; never present
```

## Band fixtures (outputs of the real #785 function, checked in the test)

The fixtures use one confirmed resume, preferred country IN, and a fixture clock of `2026-11-26`.

| Fixture | fit | location | recency | salary | coverageRatio | band |
|---|---|---|---|---|---|---|
| All inputs present | real | real | real | real | 1 | high |
| No posted date (high edge) | real | real | fallback | real | 0.8 | high |
| No date, no salary | real | real | fallback | absent | 0.65 | medium |
| Resume only (medium edge) | real | fallback | fallback | absent | 0.45 | medium |
| No resume (just below medium) | fallback | real | real | absent | 0.4 | low |
| Nothing | fallback | fallback | fallback | absent | 0 | low |
| **Absent job skills** | real (fit value 62) | real | real | real | 1 | **high** |

**Absent-skills case.** The domain-default text referred to in the task ledger is not in the repo, so this fixture
documents what the merged #785 code actually does:

- With no job skills (and no description), the fit factor still counts as `used-real-data` whenever the candidate is
  confirmed. Its value falls back to 62 instead of 77.
- So coverage stays 1 and the band stays `high`.
- The band therefore does not show that skills were never compared. This is why the band must never be read as anything
  beyond input coverage.

## Surfacing rules (default: not surfaced)

| Audience | Once the owner enables surfacing | Shown fields |
|---|---|---|
| visitor | masked (same as scores) | none |
| signed-in Free | may see | `coverageRatio`, `inputConfidence`, `label` |
| Pro | may see | `coverageRatio`, `inputConfidence`, `label` |

- `factors`, `contractVersion`, `claim` and `evidenceBasis` stay internal for every audience.
- Without `{ status: "owner_enabled", decisionId }`, `visibleFields` shows nothing to anyone.
- The audience split follows the owner's existing score visibility: visitors are masked, and signed-in Free and Pro see
  scores (`detailJobForEntitlement`, `paidGatingMatrix` tests).

## Sample exposure payload (real, from the "no date, no salary" fixture)

```json
{"contractVersion":"coverage-confidence-exposure-v1","jobId":"j1","coverageRatio":0.65,"inputConfidence":"medium",
 "factors":{"fitScore":"used-real-data","locationRemoteFit":"used-real-data","recency":"used-neutral-fallback","salaryListed":"binary-absent"},
 "label":"coverage_derived_not_calibrated","claim":"contract_only","evidenceBasis":"fixture-derived"}
```

Shown to signed-in Free once enabled: `{"coverageRatio":0.65,"inputConfidence":"medium","label":"coverage_derived_not_calibrated"}`.

## Verification matrix — row 59

| Closeout | Proven offline | Owner gates (open) |
|---|---|---|
| Partial | Payload round-trip with the label; band edges and the absent-skills case match the #785 function on fixtures; default not surfaced; audience rules; factors internal | Route or UI wiring (backend and frontend lanes); calibration from measured data (rows 61/62); live equivalence checks against served scores; the owner's surfacing decision |
