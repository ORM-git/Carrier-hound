# Multi-retriever union contract (row 66, offline half) — proposed, unwired

Contract: `multi-retriever-union-v1` in `src/lib/checklist/multiRetrieverUnion.ts`. Nothing imports it. It runs no
retriever, query, embedding or event pipeline, and accepts fixture inputs only. Every output carries
`claim: "contract_only"` and `evidenceBasis: "fixture-derived"`. A fixture union says nothing about recall, relevance or
quality.

**Today (read-only reference, unchanged):** `src/lib/jobs/recommendations.ts` builds one SQL superset pre-filter
(`buildRelevancePrefilter`) over one bounded recency pool, then scores and ranks in process
(`rankJobsByRecommendation`). There are no separately budgeted retrievers.

**Relation to #935:** #935's `unionRetrievers` cuts over-budget results down to the budget and orders by first
appearance, which depends on the order the retrievers are passed in. This contract rejects over-budget results and uses
the declared rule below, which doesn't depend on input order. Only one of the two should be kept when they merge.

## Retriever result schema

```ts
RetrieverKind = "lexical" | "semantic" | "preference" | "behavior"
RetrieverResult = {
  retrieverId: string,
  kind: RetrieverKind,
  results: Array<{ canonicalJobId: string, score: number }>,   // ranked best-first; scores are per-retriever, never fused
  budget: { requested: number, used: number },                // used must equal results.length
  evidenceBasis: "fixture",                                   // the only basis accepted
}
```

- **behavior** is declared but absent in product: there are no events or consent policy (row 67). A schema-valid
  behavior fixture is accepted as schema proof only, reported as `absent_in_product`, and never enters the union.
- **semantic** has no provider, index or cost approval (row 65). Its fixture results are unioned like any other kind,
  and the output marks them `productStatus: "absent_in_product"`.

## Budget contract

Each retriever is validated against its own budget only. A retriever is rejected as a whole, with a reason, when:

- it returns more results than `budget.requested`;
- `budget.used` doesn't match what it returned;
- it has a duplicate id within itself, a missing id, or a non-finite score;
- its `retrieverId` appears more than once (every copy is rejected, so input order doesn't matter);
- its evidence basis isn't a fixture.

A rejected retriever contributes nothing and takes no slot or budget from any other retriever.

## Canonical union and declared merge rule

Results are deduped by `canonicalJobId` only, never by similarity. Every surviving id carries `provenance`: each
contributing retriever with its kind, rank and score, sorted by `retrieverId`.

**Merge rule `best_rank_then_retriever_count_then_job_id`** (this contract's own rule):

1. `bestRank` ascending: the best rank any accepted retriever gave the job.
2. Number of contributing retrievers, descending.
3. `canonicalJobId` ascending, in code-point order.

Scores are not used, because scores from different retrievers aren't comparable. The rule doesn't depend on the order
the retrievers are passed in; the tests check every permutation of the fixtures.

**Absent kinds:** each kind reports `present`, `absent` (no retriever supplied, every one rejected, or no results) or
`absent_in_product` (behavior). An absent kind is never treated as an empty result and never fabricated.

## Sample union output (real)

The inputs are fixture retrievers `lex-fts` (j1, j2, j3), `pref-onboarding` (j2, j4, j1), `sem-fixture` (j5, j3),
`beh-fixture` (j9), and `greedy`, which has a budget of 2 but returned 3 results.

```json
{"contractVersion":"multi-retriever-union-v1","row":"66","claim":"contract_only","evidenceBasis":"fixture-derived","mergeRule":"best_rank_then_retriever_count_then_job_id",
 "union":[
  {"canonicalJobId":"j1","bestRank":1,"provenance":[{"retrieverId":"lex-fts","kind":"lexical","rank":1,"score":0.9},{"retrieverId":"pref-onboarding","kind":"preference","rank":3,"score":60}]},
  {"canonicalJobId":"j2","bestRank":1,"provenance":[{"retrieverId":"lex-fts","kind":"lexical","rank":2,"score":0.7},{"retrieverId":"pref-onboarding","kind":"preference","rank":1,"score":81}]},
  {"canonicalJobId":"j5","bestRank":1,"provenance":[{"retrieverId":"sem-fixture","kind":"semantic","rank":1,"score":0.88}]},
  {"canonicalJobId":"j3","bestRank":2,"provenance":[{"retrieverId":"lex-fts","kind":"lexical","rank":3,"score":0.4},{"retrieverId":"sem-fixture","kind":"semantic","rank":2,"score":0.8}]},
  {"canonicalJobId":"j4","bestRank":2,"provenance":[{"retrieverId":"pref-onboarding","kind":"preference","rank":2,"score":77}]}],
 "kinds":{
  "lexical":{"status":"present","reason":"1 retriever(s) with results","retrievers":["lex-fts"]},
  "semantic":{"status":"present","reason":"1 retriever(s) with results","retrievers":["sem-fixture"],"productStatus":"absent_in_product","productReason":"no semantic provider, index or cost approval (row 65 owner gate)"},
  "preference":{"status":"present","reason":"1 retriever(s) with results","retrievers":["pref-onboarding"]},
  "behavior":{"status":"absent_in_product","reason":"no behavior events or consent policy (row 67 owner gate); fixture accepted as schema proof only, excluded from the union","retrievers":["beh-fixture"]}},
 "rejected":[{"retrieverId":"greedy","reason":"over budget: 3 results for a budget of 2"}]}
```

## Verification matrix — row 66

| Closeout | Proven offline | Owner gates (open) |
|---|---|---|
| Partial | Retriever result schema, including the declared-but-absent behavior kind; independent per-retriever budgets with over-budget results rejected; dedupe by canonical id with provenance; a declared merge rule that doesn't depend on input order; absent kinds flagged | Real lexical and preference retrievers; route wiring (backend lane, `recommendations.ts` untouched); semantic provider choice and cost (row 65); behavior events and consent (row 67); live recall measurement on judged data (rows 61/62) |
