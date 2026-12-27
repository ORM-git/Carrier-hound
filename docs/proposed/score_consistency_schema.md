# Score display-consistency evidence (rows 43, 12) — proposed, unwired

Contract: `score-consistency-v1` in `src/lib/checklist/scoreConsistency.ts`. Nothing imports it, and it renders,
caches, fetches and rescores nothing. Fixtures don't show live behaviour, score accuracy or calibrated quality.

This bundle adds what #934 (`snapshotRevisionEvidence`, `qualityClaimEvidence`) leaves out, and doesn't edit #934:

- the #759 single reference-instant check;
- which field diverged (score, revision or reference instant);
- the explicit #812 `feed_stale_kept` state;
- a `consistency_only` label on every result;
- matrix entries that name the live and judged-data gates.

The #812 behaviour isn't re-implemented. The real `reconcileFeedWithDetail` from `src/lib/matcher/scoreCache.ts` runs
over the fixtures, read-only and unchanged.

## Schemas

```ts
SurfaceScore = { surface: string, jobId: string, score: number | null, scoreRevision: string | null /* scoreInputRevision() */,
                 referenceInstant: string | null /* #759 response instant */,
                 ref: { source, sourceRowId, observedAt /* caller-supplied */, mappingVersion } }

ConsistencyResult = { contractVersion: "score-consistency-v1", row: "43",
  state: present | unknown | conflicting | stale | blocked,
  phase: consistent | diverged | feed_stale_kept | incomplete,
  reason, boundary: CONSISTENCY_BOUNDARY, divergedFields: ("score" | "scoreRevision" | "referenceInstant")[],
  evidence: SurfaceScore[] /* both records, always */,
  reconciled?: { feedScoreKept, reconciledScore, scoreRevision } }

surfaceConsistency(card, detail)    // present only when score, revision and instant are all equal
reconciliationPath(feed, detail)    // revision changed, detail newer -> stale / feed_stale_kept (#812)
                                    // revision changed, detail not newer -> conflicting
CONSISTENCY_BOUNDARY = { label: "consistency_only", reason: "display consistency only: not evidence of score accuracy or calibrated recommendation quality (row 12); ..." }
```

## Sample fixture output (real, with evidence shown as source row ids)

```json
{"row":"43","state":"present","phase":"consistent","reason":"one score, one revision, one reference instant","boundary":"consistency_only","divergedFields":[],"evidence":["card-1","detail-1"]}
{"row":"43","state":"conflicting","phase":"diverged","reason":"card and detail differ on referenceInstant","boundary":"consistency_only","divergedFields":["referenceInstant"],"evidence":["card-1","detail-1"]}
{"row":"43","state":"stale","phase":"feed_stale_kept","reason":"served feed keeps 88 at the old revision until another fetch; reconciled view shows 72","boundary":"consistency_only","divergedFields":["score","scoreRevision","referenceInstant"],"evidence":["feed-1","detail-1"],"reconciled":{"feedScoreKept":88,"reconciledScore":72,"scoreRevision":"v9.p.abc"}}
```

## Verification matrix

| Row | Closeout | Proven offline | Still live-gated | Still judgment-gated | Owner gate |
|---|---|---|---|---|---|
| Row 43 | Partial | Card and detail share one score, revision and instant; the diverging field is named; #812 reconciles to the fresh score with `feed_stale_kept` | A real job whose score inputs change between feed load and detail open, captured on production responses | — | Authorization for live verification |
| Row 12 | Blocked | Every consistency result is `consistency_only` with a no-calibration reason | — | An owner-judged label set and a calibration method | Row 61 owner decision: see `docs/proposed/retrieval_evidence_schema.md` (#974), not duplicated here |

Neither row is closed by this bundle.

## Negative controls

Matching displayed numbers, marketing-copy sources and fixture scores still come back as `consistency_only`. Nothing in a
result says calibrated, measured or live-verified.
