# Score drift metrics (row 75): proposed, offline only

Script: `scripts/score-drift-metrics.ts` (`score-drift-metrics-v1`). Tests: `src/lib/eval/__tests__/scoreDriftMetrics.test.ts`.
Fixtures: `scripts/fixtures/score_drift/` (synthetic jobs and profiles, no production data).

This pack reads and writes only JSON files. It never fetches, never queries a database, reads no env and is imported by
nothing in `src/`. The scorer, routes and API payloads are unchanged. Per-record drift reasons stay with #923
(`src/lib/eval/scoreDrift.ts`); this pack adds the set-level metrics #923 does not compute, and a test checks that
the two agree.

## Snapshot format

A snapshot set is one scoring pass at one reference instant (the #759 rule: score and revision at the same instant).

```ts
SnapshotSet    = { snapshotSetId, capturedAt, scorerVersion /* MATCH_SCORE_VERSION */, records: SnapshotRecord[] }
SnapshotRecord = { jobKey, profileKey, tier: "p" | "f",
                   score            /* sharedDisplayScore(row, answers, tier === "p", instant) */,
                   scoreRevision    /* scoreInputRevision(row, tier === "p", instant) */,
                   referenceInstant,
                   breakdown        /* scoreJobRecommendation(...).breakdown, keys as returned; absent stays absent */ }
```

`record` produces snapshots by running the real scorer over `inputs.json`. A test re-records and compares with the
committed `baseline.json` and `current.json`, so no fixture value is typed by hand.

## Metric set

**1. Score distribution shift** (per tier, Pro `p` and Free `f`)

- `n`, `nullScores`, `mean`, `p10`, `p50`, `p90` of displayed scores (already clamped to 10..99).
- `histogram` over nine fixed buckets: 10-19, 20-29, ..., 80-89, 90-99.
- `psi`: population stability index between the two histograms (empty-bucket floor 1e-4).
- `meanPairDelta` and `changedBeyondTolerance` over records paired by (job, profile, tier).

**2. Version-mismatch counters**

| Counter | Meaning |
|---|---|
| `scorerVersionMismatch` | The two sets were scored by different `MATCH_SCORE_VERSION`s |
| `revisionVersionNotSetVersion` | Records whose revision prefix is not their set's scorer version (mixed-version set) |
| `revisionTierNotRecordTier` | A `.p.`/`.f.` revision recorded under the other tier |
| `revisionSameScoreSame` | Expected steady state |
| `revisionSameScoreChanged` | **Row 43 invariant violation**: a client reuses the old score for a changed one. Listed in `invariantViolations` |
| `revisionChangedScoreChanged` | Correct invalidation |
| `revisionChangedScoreSame` | Over-invalidation: a cache miss, never a wrong number |
| `baselineOnly`, `currentOnly` | Unpaired records (jobs or profiles added or removed) |

**3. Per-feature contribution shift** (per breakdown component: `roleScore`, `locationScore`, `experienceScore`,
`jobTypeScore`, `recencyScore`, plus `resumeScore` and `preferredSkillsScore` when present)

- `meanBefore`, `meanAfter`, `meanShift` and `pairsChanged` over pairs where both sides have the component.
- `presentOneSideOnly`: a component that appears or disappears is counted, never read as 0.

Tolerance is a caller argument (`--tolerance`, default 0). There are no alert thresholds for PSI or shifts: setting
them is a policy decision, so the pack reports raw values only.

## Fixture result (real output, abridged)

Baseline at `2026-11-20T20:00Z`, current at `2026-11-21T06:00Z`, with two job revisions: a salary-period change
(`monthly` to `yearly`) and a country-only update (`country: "India"` to `null`).

```
versionCounters: revisionSameScoreSame 16, revisionSameScoreChanged 2, revisionChangedScoreChanged 4, revisionChangedScoreSame 2
invariantViolations: backendRemoteCountryOnly x indiaBackend, p and f: 73 -> 63 under one revision
psi: p 1.188, f 0.618   featureShift moved: locationScore, recencyScore
```

## Finding surfaced by the fixtures (reported, not fixed)

`scoreJobRecommendation` reads `jobs.country` (region match and eligibility), and every jobs route selects it, but
`SCORE_INPUT_COLUMNS` in `src/lib/matcher/scoring.ts` does not include it. A country-only update changes the score
while `scoreInputRevision` stays the same, so `withFeedScore` or the score cache can keep the stale number. This pack
changes no production code. The fix needs a scorer-side change: add `country` to the revision columns. That
change also invalidates every stored revision once. It is pinned by an `it.fails` test in
`src/lib/__tests__/scoreSameScoreInvariant.test.ts`, which turns red once the gap is fixed.

## Owner decisions (2 Dec 2026)

- **Country revision gap: not fixed.** `country` stays out of the score-input revision and the scorer stays
  untouched. The `it.fails` test remains as documentation of the known gap.
- **Judged relevance: pending** until the owner supplies row 61 labels.
- **Runtime capture:** decided at design level in `docs/proposed/score_snapshot_format.md` (#1041). The rules are
  derived data only, 1% sampling, the main jobs feed route only, 30-day retention, deletion with the user's account,
  and no production writes or SQL from this work.

## Owner-pending gates (original questions, kept for the record; see decisions above)

1. **Judged-relevance data.** Should drift be measured against an owner-judged relevance set, and who labels it?
   Without one, these metrics show only that scores *moved*, not whether ranking got better or worse. The row 61
   calibration decision is in `docs/proposed/retrieval_evidence_schema.md` (#974) and is not duplicated here.
2. **Production runtime counters and instrumentation.** Should production record score snapshots or emit
   `revisionSameScoreChanged`-style counters? If so, where are they stored, how long are they kept, how are they
   sampled, and with what privacy review? Nothing here wires any runtime counter, job or store.
3. **Alert thresholds.** If runtime counters are approved, what PSI or `meanShift` levels need action? No default is
   set here.
4. **Country revision gap.** Should `country` join the score-input revision? That is a scorer change that
   invalidates every cached revision once. See the finding above.

## Companion suites in this pack (rows 43 and 12)

- `src/lib/__tests__/scoreSameScoreInvariant.test.ts` (row 43). This suite covers:
  - card row vs detail row over a 3 job x 3 profile x Pro/Free x 8 instant grid, checking an identical score,
    revision and explanation inputs (breakdown plus reasons);
  - an hourly sweep proving that an equal revision means an equal score and explanation in every recency tier;
  - a salary-period revision combined with a recency-tier crossing on the changed-revision path;
  - reference-instant mixing as a detectable negative control;
  - "changed input must change the score" controls;
  - the `country` finding, pinned with `it.fails`.

  It fills gaps beside #756/#759/#812/#869/#753 and does not repeat them.
- `src/components/jobs/__tests__/scoreDisplaySingleSource.test.tsx` (row 12). The card, desktop header, #753
  four-tile mobile Match Score and Match Insights all read one shared score or one `computeFitDiagnostics` result
  per response. No tile recomputes, a re-render does not recompute, and a changed job moves every tile together.
  Free tiles stay masked and never show a stale Pro score.

## What this is not

It is not production behaviour, relevance or calibration evidence, or a live probe. It does not close row 75: the
metric definitions and offline computation are done, and runtime collection waits on the gates above.
