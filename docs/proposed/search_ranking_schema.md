# Search ranking evidence (rows 63, 64) — proposed, unwired

Contract: `search-ranking-evidence-v1` in `src/lib/checklist/searchRankingEvidence.ts`. The module is pure and unwired.
The tests run it only against a local throwaway PGlite database built inside the test. Nothing here touches production
or staging, the search route, `searchFts.ts` or any migration file.

## What is true today (read-only reference)

- **DDL in the repo:** `supabase/migrations/20261001_filter_upgrades.sql` is the only `search_vector` DDL. It declares a
  generated `tsvector` column (`english`: title A, company B, description C) and `jobs_search_vector_idx USING GIN`.
  The owner SQL `20261201a-c` (trigger, backfill, GIN), which `searchFts.ts` cites, **is not in the repo**, so its exact
  shape is not checked here.
- **The search route** (`src/app/api/jobs/search/route.ts`, via `ftsOrClause`) filters on `search_vector @@
  websearch_to_tsquery('english', q)` OR the legacy per-word 5-field `ILIKE '%w%'`. It **orders by `posted_at DESC NULLS
  LAST, id DESC`**, never by `ts_rank`. Without FTS support it falls back to the legacy ILIKE predicate, with the same order.

## Contract

```ts
DECLARED_SHAPE = { migration, column: "search_vector", type: "tsvector", generated: true, config: "english",
                   weights: { title: "A", company: "B", description: "C" }, index: { name: "jobs_search_vector_idx", method: "gin" } }
orderingSql(kind: "legacy_ilike_recency" | "route_fts_or_ilike_recency" | "ts_rank", query) -> { text, params }
  // The same word split as ftsOrClause. ts_rank = the same route predicate, ORDER BY ts_rank DESC, posted_at DESC NULLS LAST, id DESC
compareOrderings(a: { name, ids }, b: { name, ids }, titles) ->
  { contractVersion, label: "ordering_difference_only", reason, state: "identical" | "differs",
    orderings, moved: [{ id, title, [a.name]: pos, [b.name]: pos }], only_in_<a>: [...], only_in_<b>: [...] }
SEARCH_RANKING_MATRIX  // rows 63 / 64, claim "local_only"
```

## Fixture orderings (real local PGlite output, query `react developer`)

| id | title | company | posted_at |
|---|---|---|---|
| j1 | Senior React Developer | Acme | 2026-11-01 |
| j2 | Frontend Engineer (description: "react developer") | Bolt | 2026-11-30 |
| j3 | React Native Developers | Cove | 2026-11-20 |
| j4 | Developer Advocate | Reactor Labs | 2026-11-25 |
| j5 | React Development Lead | Dune | 2026-11-10 |
| j6 | Data Analyst | Echo | 2026-12-01 |

```
legacy_ilike_recency        [j2, j4, j3, j1]
route_fts_or_ilike_recency  [j2, j4, j3, j5, j1]
ts_rank                     [j5, j1, j3, j2, j4]
```

```json
{"label":"ordering_difference_only","state":"differs",
 "moved":[{"id":"j2","title":"Frontend Engineer","route":1,"ts_rank":4},{"id":"j4","title":"Developer Advocate","route":2,"ts_rank":5},
          {"id":"j5","title":"React Development Lead","route":4,"ts_rank":1},{"id":"j1","title":"Senior React Developer","route":5,"ts_rank":2}],
 "only_in_route":[],"only_in_ts_rank":[]}
{"label":"ordering_difference_only","state":"differs","moved":[{"id":"j1","legacy":4,"route":5}],
 "only_in_legacy":[],"only_in_route":[{"id":"j5","title":"React Development Lead","legacy":null,"route":4}]}
```

**Mechanism (not a judgment):**

- j1 and j5 have equal `ts_rank`, and the recency tiebreak puts j5 first.
- j4 matches only through the legacy substring `react` inside `Reactor`, so its `ts_rank` is about 0.
- j5 reaches the route only through FTS stemming: `development` and `developer` both stem to `develop`, and the legacy
  `%developer%` doesn't match `Development`.

Each result is a **difference, not a quality verdict**. Whether any ordering is better needs judged relevance data: see
rows 61/62 in `docs/proposed/retrieval_evidence_schema.md` (#974).

## Staged EXPLAIN — OWNER-RUN, READ-ONLY (row 63 plan usage on prod)

Text only. The owner runs it on prod. This bundle runs it only on the local test database, where a plan proves nothing
about prod. It adds to `docs/proposed/row63_4_live_explain.READONLY.sql` on main (FTS and route-shape plans): index
validity, a `ts_rank`-ordered plan, and an index-usage counter. No statement changes data.

<!-- STAGED-EXPLAIN:BEGIN -->
```sql
-- OWNER-RUN, READ-ONLY. 1) The column and index exist, and the index is valid and ready.
SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS type, a.attgenerated
FROM pg_attribute a WHERE a.attrelid = 'public.jobs'::regclass AND a.attname = 'search_vector' AND NOT a.attisdropped;
SELECT c.relname, am.amname, i.indisvalid, i.indisready
FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_am am ON am.oid = c.relam
WHERE c.relname = 'jobs_search_vector_idx';

-- 2) Is the index used for the FTS predicate alone? Expect a Bitmap Index Scan on jobs_search_vector_idx.
EXPLAIN (ANALYZE, BUFFERS)
SELECT id FROM public.jobs
WHERE search_vector @@ websearch_to_tsquery('english', 'react developer') AND is_active = true AND status = 'active'
ORDER BY posted_at DESC NULLS LAST, id DESC LIMIT 25;

-- 3) Plan for the ts_rank candidate ordering (the row 64 route switch, not yet live).
EXPLAIN (ANALYZE, BUFFERS)
SELECT id FROM public.jobs
WHERE search_vector @@ websearch_to_tsquery('english', 'react developer') AND is_active = true AND status = 'active'
ORDER BY ts_rank(search_vector, websearch_to_tsquery('english', 'react developer')) DESC, posted_at DESC NULLS LAST, id DESC LIMIT 25;

-- 4) Usage counter. Read it before and after a few live searches; growth shows the index serves real traffic.
SELECT indexrelname, idx_scan, idx_tup_read FROM pg_stat_user_indexes WHERE indexrelname = 'jobs_search_vector_idx';
```
<!-- STAGED-EXPLAIN:END -->

## Verification matrix

| Row | Closeout | Proven locally | Owner gates (open) |
|---|---|---|---|
| 63 | Partial | A local schema built from the 20261001 DDL has the declared generated column and GIN index; the staged EXPLAIN parses, and on the local DB the FTS plan can use the index | Owner-run EXPLAIN and the usage counter on prod; the `20261201a-c` trigger DDL isn't in the repo, so its shape is unchecked |
| 64 | Blocked | Over fixtures, `ts_rank` and the current route ordering are compared with every moved row named; legacy vs route membership is compared | Route switch to `ts_rank` by the search-route owners and the owner; judged relevance data (rows 61/62, #974) to say whether an ordering is better |

Local plans, fixture orderings and passing tests never count as production index usage or ranking-quality evidence.

**Note:** the row 63/64 proposal text in `docs/proposed/retrieval_evidence_schema.md` (#974) suggested a new `search_tsv`
column. That is superseded: `search_vector` already exists, so that text should not be applied.
