# Verify: row 73 (shared response cache)

Flag: `SHARED_RESPONSE_CACHE_ENABLED` (server, strict `"true"`, default OFF). Also needs `RANKING_POOL_VERSION`
(data version) and `UPSTASH_REDIS_REST_URL`/`_TOKEN`; without either, nothing is cached even with the flag ON.

## Behaviour
- Route: `GET /api/jobs/search`, guest requests only (no `Authorization` header), not `?id=`.
- Key: `cc:v1:resp:{route}:t-{tier}:c-{country}:dv-{RANKING_POOL_VERSION}:sv-search-response-v1:q-{normalised query}`.
- Free and Pro (any `Authorization` header) never read or write it: their bodies carry the user's own matchScore,
  currency and eligibility. A body with `isPro: true` or a non-null `matchScore` is refused at write time too.
- Invalidation: a new `RANKING_POOL_VERSION` (or schema version) misses every old entry; hard max age 120 s on read.
- A hit returns the same bytes with `x-cm-shared-cache: hit`. Rate limit still runs before the lookup.
- Any cache error: normal path, same status and body.

## Steps (owner)
1. Now (flag OFF): `node docs/verify/row73.check.mjs` (2 GETs). Expect 3 PASS.
2. Needs deploy + flag: set `SHARED_RESPONSE_CACHE_ENABLED=true` and `RANKING_POOL_VERSION=<current wave>` (Upstash
   already configured?), redeploy, then `node docs/verify/row73.check.mjs expect-on` (3 GETs). Expect 5 PASS.
   - Tier check: the request with `Authorization` gets no `x-cm-shared-cache` header, so it cannot see a guest entry.
     Free and Pro bodies are never stored, so no tier can see another tier's body.
3. Rollback: unset the flag. Entries expire within 120 s; changing `RANKING_POOL_VERSION` also orphans them at once.

No database change, so no SQL.

## Task 10: signed-in shared cache (separate flag, OFF)
Design: `docs/design/signed-in-shared-cache.md`. Flag: `SIGNED_IN_SHARED_CACHE_ENABLED` (strict `"true"`, default OFF).
`RANKING_POOL_VERSION` is unchanged and stays the data version.
- Cached: only the user-independent ranked rows of one page plus paging facts (`hasNextPage`, `nextCursor`,
  `approximateTotalCount`, `totalCountScope`), keyed by tier (`free` / `pro`), country, data version,
  schema `search-rows-v1` and the full query. The store refuses any entry containing a per-user field.
- Recomputed on every request: matchScore/scoreRevision, currency, per-company cap, company group ids, masking.
- Bypassed: flag OFF, no `RANKING_POOL_VERSION`, guests (row 73 guest cache), `?id=`, eligibility filter active,
  any cache error.
- Tests: `src/app/api/jobs/search/__tests__/signedInSharedCacheRoute.test.ts` (10): tier isolation, per-user fields
  excluded, hit body equals the user's own OFF body, OFF (unset, "", TRUE, 1) zero cache calls, cache failure = OFF body,
  eligibility bypass. Mutation (key tier forced to `free`) fails the tier-isolation test; reverted.

### Steps (owner)
1. Now: nothing visible without a deploy (signed-in requests need a login, which the check script must not do). Needs deploy.
2. After deploy: set `SIGNED_IN_SHARED_CACHE_ENABLED=true` (with `RANKING_POOL_VERSION` and Upstash already set).
   Expected: two signed-in Free users running the same search see the same job ids and each sees their own matchScore.
3. Rollback: unset `SIGNED_IN_SHARED_CACHE_ENABLED`. Entries are never read once OFF and expire within 120 s.

No database change, so no SQL.
