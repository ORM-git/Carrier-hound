# Row 66: multi-retriever union (verify pack)

Flag: `SEARCH_RETRIEVER_UNION_ENABLED` (server, strict `"true"`, default OFF). Code: `src/lib/jobs/retrieverUnion.ts`, one hook in `src/app/api/jobs/search/route.ts`.

## What it does when ON

Page 1 of a keyword-only search with at least two words of 3+ characters, where the lexical retriever returned fewer than `pageSize` rows:

- One bounded fallback query runs: title ILIKE any word (at most 5 words), the same visibility and active filters, the same sort, and `LIMIT pageSize+1`.
- Rows are merged: lexical rows first in their own order, then fallback rows. Duplicates by job id are dropped and the total is capped at `pageSize`.
- A log line `SEARCH_RETRIEVER_UNION` carries the evidence: each retriever's status and count, and for each row the retrievers that returned it.
- Any other filter, page 2 or later, a cursor, an eligibility filter, or a full page 1 skips the union.
- A fallback error leaves the response exactly as it would be with the flag OFF.

No semantic or vector retrieval; no screen or wording change.

## Checks

| Claim | Status | How |
|---|---|---|
| OFF is byte-identical (unset, "false", "TRUE"), with no fallback query | VERIFIED IN CI | `src/app/api/jobs/search/__tests__/retrieverUnionRoute.test.ts` |
| ON merges, dedupes and keeps a stable order; a gated-out request or a failing fallback gives the OFF bytes | VERIFIED IN CI | same file |
| Union rules: duplicates, one retriever failing, empty, ties, cap, mutation tests | VERIFIED IN CI | `src/lib/jobs/__tests__/retrieverUnion.test.ts` |
| Scan guard strips comments first; only the search route imports the union | VERIFIED IN CI | same file |
| Fallback query is index-served and bounded on production | NOT VERIFIED: the owner runs `docs/proposed/row66_fallback_explain.READONLY.sql`, then `node scripts/check-row66-explain.mjs <plan.txt>` | expect PASS (no Seq Scan on jobs, a Limit node) |
| Live behaviour ON | NOT VERIFIED: needs a deploy plus the flag set to `true` | see below |

No live GETs were run: the flag is OFF and this code is not deployed, so production cannot show anything new yet.

## After the owner deploys and sets the flag (owner only)

1. Run `GET /api/jobs/search?q=<three rare words>&page=1&pageSize=20`, using words that the full-text search matches poorly.
   - Expected: the job count is at least what it was with the flag OFF, and no id repeats.
2. Repeat the same GET.
   - Expected: the ids come back in the same order.
3. Add `&category=<any>` to the same GET.
   - Expected: the same body as with the flag OFF (gated out).
4. In the logs, look for `SEARCH_RETRIEVER_UNION`.
   - Expected: `evidence` lists both retrievers, and `added` is 1 or more.
5. Rollback: unset the flag. No SQL is involved.
