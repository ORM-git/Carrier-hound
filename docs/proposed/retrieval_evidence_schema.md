# Retrieval / matching evidence (gap bundle) — proposed, unwired

Contract: `retrieval-evidence-v1` in `src/lib/checklist/retrievalEvidence.ts`. Nothing imports it, and it writes,
caches, deletes, fetches and ranks nothing. Fixture results don't show live coverage, production ranking quality or
calibration.

This bundle covers only what open PRs #934 (rows 59/61/62) and #935 (rows 63–71) leave out. It doesn't edit them.

## Row map

| Row | Status here | Where |
|---|---|---|
| 59 | code: field-level coverage → confidence | `coverageConfidence` (#934 `coverageEvidence` takes a precomputed ratio) |
| 62 | code: owner-gated NDCG@10 wrapper | `ndcgAt10Evidence` over `src/lib/eval/rankingMetrics.ts` (math already on main) |
| 66 | **covered by #935, not rebuilt** | `unionRetrievers`: merges on canonical key with per-retriever provenance and no fused score |
| 68 | code: inputs hash / retriever versions / staleness | `snapshotState` |
| 71 | code: DRY_RUN_ONLY multi-snapshot plan | `planSnapshotDropBackfill` |
| 61 | owner-gated | Owner decision below |
| 65 | owner-gated | Owner decision below |
| 67 | owner-gated | Owner decision below |
| 63 / 64 | staged proposal text only | Section below (no migration file) |
| 69 | blocked by lane | Stable pagination belongs to the search-route owners |
| 70 | blocked by lane | Merged in #967 |

## Shared state model

`EvidenceState = present | unknown | conflicting | stale | blocked`. `SourceRef = { source, sourceRowId, observedAt,
mappingVersion }`, with `observedAt` always supplied by the caller. Both have the same shape as #938's `dataEvidence.ts`
and are duplicated here until #938 merges. Every result is `{ contractVersion, row, state, reason, value? }`.

## Schemas

```ts
// Row 59
coverageConfidence({ score: number | null, required: string[], fields: Record<string, { state: EvidenceState; ref?: SourceRef }> })
  -> value: { score /* passed through untouched */, confidence /* present ÷ required, 0..1 */,
              claim: "data_completeness_not_probability", coverage: Record<EvidenceState, string[]> }
// A field marked present without a complete SourceRef counts as unknown. Empty `required` returns blocked.

// Row 62
ndcgAt10Evidence({ ranked, scores, pool, judgments?: { setId, source: "owner_judged" | "synthetic" | "fixture", labels } })
  -> value: { setId, source, claim: "measured_on_supplied_set" | "harness_only", k: 10, ndcgAt10, metrics }
// With no judgments, or an unrecognised source, it returns blocked. Only owner_judged reaches "measured_on_supplied_set", and even that isn't production quality.

// Row 68
RankedSnapshot = { snapshotId, inputsHash, computedAt, retrieverVersions: Record<string,string>, rowCount, contractVersion }
snapshotState(snapshot, { now, maxAgeMs, currentInputsHash, currentRetrieverVersions })
// unknown = record incomplete; blocked = policy incomplete; conflicting = computedAt after now;
// stale = hash differs | versions differ | age > maxAgeMs; present = all current.

// Row 71
planSnapshotDropBackfill(TieredSnapshot[] /* + tier, remainingRows */, policy & { tiers: string[] /* ordered, approved */ })
  -> { contractVersion, row: "71", mode: "DRY_RUN_ONLY",
       actions: [{ snapshotId, action: would_drop_and_backfill | would_continue | would_continue_next_tier | exhausted | hold, reason, nextTier? }] }
// Unknown or blocked evidence leads to hold. It never drops. Approval for relaxed tiers is row 49 (an owner decision); the caller passes only approved tiers.
```

## Sample fixture output (real output, abridged)

```json
{ "row": "59", "state": "unknown", "reason": "confidence lowered: 2/4 required field(s) not present",
  "value": { "score": 72, "confidence": 0.5, "claim": "data_completeness_not_probability",
    "coverage": { "present": ["skills","location"], "unknown": ["seniority"], "conflicting": [], "stale": ["salary"], "blocked": [] } } }
{ "row": "62", "state": "present", "reason": "fixture judgments: tests the harness, not ranking quality",
  "value": { "setId": "fx-1", "source": "fixture", "claim": "harness_only", "k": 10, "ndcgAt10": 0.547831481922746 } }
{ "row": "62", "state": "blocked", "reason": "no supplied judgments: judged ranking data is owner-gated; NDCG@10 not computed" }
{ "row": "71", "mode": "DRY_RUN_ONLY", "actions": [
  { "snapshotId": "s-ok",   "action": "would_continue",           "reason": "10 row(s) left in tier exact" },
  { "snapshotId": "s-hash", "action": "would_drop_and_backfill",  "reason": "inputsHash differs from currentInputsHash" },
  { "snapshotId": "s-done", "action": "would_continue_next_tier", "reason": "tier exact exhausted", "nextTier": "nearby" },
  { "snapshotId": "s-bad",  "action": "hold",                     "reason": "unknown: snapshot missing: computedAt" } ] }
```

## Owner decision — Row 61: calibrated labels and thresholds

- **Owner gate:** owner approval of a judged production label set and a calibration method.
- **Required data:** profile and job pairs from real searches, each with a relevance grade (0–3) and eligibility,
  judged blind to the score.
- **Collection method (to decide):** owner or recruiter judging against a written rubric, with a second judge on a sample
  to measure agreement.
- **Privacy scope (to decide):** whether judges see profile fields, and for how long label sets are kept.
- **Unknown-state behaviour:** with no approved label set, scores are not calibrated. The UI keeps showing raw scores and
  coverage. Nothing produces a threshold, a band or a "% match" probability. Synthetic or fixture labels are only
  `harness_only`.
- No threshold code exists in this bundle.

## Owner decision — Row 65: semantic / vector retrieval

- **Owner gate:** approval of infrastructure, provider and cost. #935's `vectorRetrievalGate` blocks until the provider,
  index, cost approval and consent policy are all supplied.
- **Options:** pgvector in the existing Postgres, a hosted vector database, or no semantic retrieval.
- **Cost questions:** embedding cost per job and per profile, re-embedding when the model changes, index storage, and
  query latency budget.
- **Absent or unknown vectors:** a job without an embedding is left out of the semantic retriever only. It isn't penalised
  and still appears through lexical and preference retrievers. A missing vector is `unknown`, never a similarity of 0.
- No vector search, embedding call or index exists in this bundle.

## Owner decision — Row 67: behavioral ranking

- **Owner gate:** approval of a consent policy, a data policy and the owner. #935's `behavioralRankingGate` blocks without
  them.
- **Required events (to decide):** impression (with position), detail open, apply click, save and dismiss, each with a
  caller-supplied timestamp and ranking snapshot id.
- **Consent questions:** whether the user opts in or out, how long events are kept, whether they are per user or
  aggregated only, and how deletion requests flow through.
- **Cold start:** with no events, or no consent, ranking stays content-only. Behaviour is never imputed, and a missing
  event is not negative feedback.
- No event collection, synthetic events or model exist in this bundle.

## Staged proposal — Rows 63 / 64: FTS / trigram index and lexical ranking (NOT APPLIED)

This is proposal text only. There is no migration file and nothing has been executed. Applying it needs owner SQL review.
The read-only preflight is #935's `docs/proposed/row63-fts-preflight.READONLY.sql`, plus
`docs/proposed/row63_4_live_explain.READONLY.sql` on main. Table and column names below must be confirmed against the live
schema before anyone writes a migration.

```sql
-- PROPOSAL ONLY. Do not run. Needs an owner decision on names, weights and lock impact (use CONCURRENTLY).
-- Row 63: generated search vector + GIN index. The trigram half already exists on main:
--   supabase/migrations/20261106k_autocomplete_pg_trgm.sql creates pg_trgm and jobs_title_trgm_idx, so it is NOT re-proposed.
-- ALTER TABLE jobs ADD COLUMN search_tsv tsvector GENERATED ALWAYS AS (
--   setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
--   setweight(to_tsvector('simple', coalesce(company_name, '')), 'B') ||
--   setweight(to_tsvector('simple', coalesce(description, '')), 'C')) STORED;
-- CREATE INDEX CONCURRENTLY jobs_search_tsv_gin ON jobs USING gin (search_tsv);
-- Row 64: lexical ranking = ts_rank_cd(search_tsv, websearch_to_tsquery('simple', $1)), bounded by a caller LIMIT,
--   ordered by rank then a stable key (see #935 lexicalRetrieval and the #967 cursor order).
```

Open owner questions: whether to use the `simple` or `english` dictionary, whether description weight risks the
generated-column rewrite cost on a large table, and what the write amplification is during ingest. `pg_trgm` is already
covered by `20261106k`.

## Negative controls

Fixture rankings, synthetic or fixture judgments, and marketing copy never count as calibrated labels, production ranking
quality or live coverage. Row 62 marks them `harness_only`. Row 59 confidence is always
`data_completeness_not_probability`.
