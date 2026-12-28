# Rows 18/19: Pro text search, split the two predicate branches (PROPOSED, unwired)

Status: proposal only. Nothing in `src/lib/jobs/searchFts.ts` or `src/app/api/jobs/search/route.ts` is
changed by this note, and Build owns the search path. What follows is the shape I would build, the recall
each shape costs, and the measurement that settles the choice before any code moves.

## What the route does today

`src/lib/jobs/searchFts.ts` builds one PostgREST `or()` clause per search:

- `search_vector @@ websearch_to_tsquery('english', q)` (the GIN index), OR
- the legacy per-word substring predicate: for each word of 2+ characters, `title ILIKE %word%` OR
  `company ILIKE %word%` OR `location ILIKE %word%` (the trigram indexes), AND across words.

`shouldAttemptFts` gates it to the service-key `jobs` table path with no excluded skills, so the guest path
and the `jobs_public` path keep the legacy predicate alone. The file's own header states the intent: recall
can only grow, never shrink, because the OR is a union of the stemmed matches and the fragment matches.

The OR is the cost. One SQL predicate that names two index families cannot be answered by either one alone,
so the planner has to build both sides and combine them.

## What it costs (evidence, and whose it is)

From the issues doc, rows 18 and 19 (QA and main's measurements, not mine, taken 11 Dec 2026 around 00:27
IST on the live site, signed in Pro):

- the OR'd predicate takes 5.2 s against 1.6 s for either branch alone;
- `GET /api/jobs/search?q=engineer&page=2&pageSize=25&level=mid&cursor=...` answered HTTP 503 at 9.901 s,
  and page 1 of the same search answered 200 at 15.471 s.

Mine, today 09:52 IST, guest path, three URLs twice each, `curl` wall time on careermonke.com:

| Request | First | Repeat |
|---|---|---|
| `q=engineer&page=1&pageSize=25` | 1.75 s | 0.35 s |
| `page=1&pageSize=25` (no query) | 1.69 s | 0.38 s |
| `q=zzzznotarealterm&page=1&pageSize=25` | 1.30 s | 0.35 s |

That reproduces row 18's floor and nothing about the OR: the guest path never builds the FTS clause, and a
term matching nothing costs the same as one matching everything. The repeat column is the guest response
cache. So the guest numbers are context for the floor, not evidence about this row.

## Why the row's own suggestion does not fix the 503

Row 19's suggested fix is "run FTS first, fall back to ILIKE only when FTS returns under a threshold". That
helps exactly the queries that are already fast, and does nothing for the one that failed:

- a common term fills the page from FTS, so the ILIKE branch never runs: 1.6 s instead of 5.2 s, a real win;
- a rare term returns few rows from FTS, so the ILIKE branch runs: back to the slow path, and that is the
  shape that returned 503 at 9.9 s.

The threshold decides when the expensive branch runs, not whether the request can fail. If the goal is that
a slow fallback cannot take the page down, the branches have to be separated into requests that can fail
independently.

## Three shapes that do bound the failure

**A. Two queries in the route, second one budgeted.** Run the FTS query; if it returns fewer rows than the
page needs, run the legacy query as a second, separate request with its own statement timeout, and on
timeout answer the FTS rows instead of failing the request. The route already has the shape this needs: when
its search window budget expires it serves a degraded body rather than waiting (`route.ts` around :904-974,
`{ degraded: true, jobs: [], ... }`), so the fallback would extend that existing answer instead of inventing
a new one. Recall: unchanged from today whenever the fallback completes; when it does not, the user sees
FTS-only results and a degraded marker instead of a 503.
Cost: two round trips on the thin-FTS path, one on the common path. This is the only shape that turns the
9.9 s 503 into an answer.

**B. Choose one branch by query shape, never OR.** One word (or a query whose terms are all short) goes to
the trigram predicate; multi-word goes to FTS. No OR anywhere, so each query is planned for one index. Cost:
one branch, always, about 1.6 s by the row's numbers. Recall: this is the expensive option in the honest
sense, because today's union finds rows that neither branch finds alone, and shape routing drops the other
branch's matches for every query rather than only for thin ones.

**C. Keep the union, cap what it can cost.** Same single query, but ask for a bounded number of rows per
branch (a lateral union of two limited subqueries, or an RPC that does it in one statement) instead of letting
the planner combine full index scans. Cost: bounded by the limits. Recall: complete for the top of each
branch, incomplete deeper, which for a paginated list is usually the same thing, but it is a change to what
page 2 means and it needs a database change, so it is Build's and the owner's, not mine.

## What I would do, in this order

1. **A**, because it is the only one that addresses the failure, it needs no schema change, and it reuses a
   degradation pattern the route already has.
2. Measure **whether the fallback ever fires in practice** before building **B** or **C**. If FTS alone fills
   a page for most real queries, the legacy branch is pure cost for those queries and A already captures the
   win. If it fires often, the union is doing real work and B and C are the wrong direction.

## Measurement that settles it, before code

Read-only, for Build or the owner to run (I do not run SQL against production):

```sql
-- 1. How often does FTS alone fill a page? Per query, count FTS matches only.
SELECT q, count(*) FROM (
  SELECT unnest(ARRAY['engineer','developer','data','intern','react','nurse','driver','manager']) AS q
) s, LATERAL (
  SELECT 1 FROM public.jobs j
  WHERE j.search_vector @@ websearch_to_tsquery('english', s.q)
  LIMIT 25
) m GROUP BY q;
```

```sql
-- 2. What the OR costs against each branch, same query, same filters.
EXPLAIN (ANALYZE, BUFFERS) SELECT id FROM public.jobs
WHERE search_vector @@ websearch_to_tsquery('english','engineer')
   OR (title ILIKE '%engineer%' OR company ILIKE '%engineer%' OR location ILIKE '%engineer%')
LIMIT 25;
```

```sql
-- 3. Recall cost of dropping the legacy branch: rows only the legacy branch finds, per query.
SELECT count(*) FROM public.jobs
WHERE (title ILIKE '%engineer%' OR company ILIKE '%engineer%' OR location ILIKE '%engineer%')
  AND NOT (search_vector @@ websearch_to_tsquery('english','engineer'));
```

If 3 is small for the real query mix, the union is not worth 3.6 s of extra latency and A's fallback will
rarely fire; if it is large, the union is load-bearing and the answer is C, not A.

## Open decision, and whose it is

The recall question is the owner's: today's OR is deliberately a union, and any shape above gives something
up for the slow queries. A keeps the union but may answer without it; B gives it up everywhere; C keeps it
for the top of the list only. I would put A in front of him with the numbers from query 3 attached, because
that is the one number that turns the choice from taste into arithmetic.

## What this note does not decide

- It does not touch the route, the predicate builder, or the indexes; Build owns all three.
- It does not re-open the guest path, which never builds this clause.
- It does not claim the 503 is fixed: nothing has been run against production, and the two numbers it relies
  on are QA's and main's, not mine.
