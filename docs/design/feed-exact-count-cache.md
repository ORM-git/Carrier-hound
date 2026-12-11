# Design: a cached exact count for the guest feed

Status: proposal. Nothing here is implemented. One decision is open and marked below.

## What is slow, and where

**Correction, 2026-12-11.** An earlier version of this page said the guest feed still asks for an exact count. It does not. `FEED_NO_COUNT` became the default in #1616 and #1627, so `/api/jobs/search` answers `totalCount: null` and the feed claims no number. The exact counts that remain are on other surfaces, listed below. The cache machinery in this document is unchanged; the target is.

The browser feed does still contain a count, on the fallback path: when `/api/jobs/search` fails or answers something unusable, `src/app/jobs/page.tsx` falls through to `getLiveJobs()` in `src/lib/jobs/service.ts`, which queries PostgREST directly and sends `count: "exact"` (`buildBaseQuery`, line 949). That path is rare, but it is the one that runs when the server is already having a bad time.

Where exact counts are still asked for, from a grep of `src` excluding tests:

| surface | query | frequency |
| --- | --- | --- |
| Radar globe drawer (`JobRadarGlobe.tsx:570`) | `count: "exact"` with `location ILIKE '%city%'` plus up to four filters | one per city click |
| `/api/jobs/top10:349` | exact count of the whole visible corpus | one per request |
| `/api/stats:200` | exact count, authenticated callers only | one per request, 45 s cache behind a flag |
| feed fallback (`service.ts:951`, `:1106`) | exact count over the app's projection | only when the server route fails |
| `service.ts:1826` | exact count, `head: true` | depends on the caller |

Measured on production, 2026-12-11, `EXPLAIN (ANALYZE, BUFFERS)` against `public.jobs`:

| statement | warm | worst observed |
| --- | --- | --- |
| page read, app's projection, `LIMIT 25` (after the flatten in #1690) | 0.24 - 5.7 ms | - |
| `count(*)`, base guest filter | 242 - 410 ms | 2,884 ms |
| `count(*)`, base filter plus `category IN ('engineering','software')` | 354 - 410 ms | 16,656 ms |

The globe's count was not measured. It is the same shape and then some: an unindexed `location ILIKE` on top of the base predicate, so expect the category number or worse.

The cost is not a curiosity. On 11 Dec `/api/jobs/suggested-searches` was returning 503 for every request because it ran 13 exact counts in parallel through the view; the fix was to stop counting entirely and histogram one early-stopping read instead. That route's header now records that a single exact count on that predicate is cancelled by the statement timeout at about 15 s.

So the honest statement of the problem: the feed is already count-free, the remaining exact counts are on the globe drawer, top-10 and the authenticated stats call, and any of them can cost hundreds of milliseconds warm and tens of seconds cold.

## What is cached

One Redis entry per filter set, holding the exact number and when it was computed.

- **Key**: `cc:v1:count:{dataVersion}:{filterSignature}`
  - `filterSignature` is `filterSignature()` from `src/lib/checklist/sharedCacheContract.ts`, the same canonical serialiser the response cache uses, applied to the request's filters with `page`, `cursor`, `sortBy` and `pageSize` removed. The key is derived from the filters, never from the page, so page 2 and page 1 share one entry.
  - `dataVersion` is `RANKING_POOL_VERSION`, the ingestion wave, as the response cache uses. A new wave cannot serve an old count.
- **Value**: `{"n": 634127, "computedAt": 1765…, "scope": "matched"}`.
- **Windows**: fresh for 120 s; after that, served stale for up to 900 s while a refresh runs; older than that is a miss. The Redis key itself gets a 3,600 s TTL as a floor, not a promise.
- **Identity-independent by construction**: the count does not depend on who is asking. The view's `WHERE` is `jobs.is_active = true` and the app's filters; the viewer only appears inside the masking `CASE` expressions, which change values, not row membership. So one entry serves guest, Free and Pro for the same filters. That is checked by the tests rather than assumed.
- **Exact only.** No `estimated`, no rounding, no "about". If the count query errors or hits the statement timeout, the entry keeps its stale value; if there is none, the response carries `totalCount: null`, which `resolveSearchTotal()` and the feed already render as "not counted" rather than zero.

## Staleness, honestly

**At 120 s fresh and 16 inserts a minute, the count can be about 30 rows behind out of roughly 634,000, and up to about 240 at the 900 s ceiling.** Written in those words on purpose: the cached count is not exact, and nobody should later report it as exact. Ingestion was measured at 16 inserts a minute on 2026-12-11 (`pg_stat_user_tables.n_tup_ins`, 60 s sample), plus deactivations.

The number shown is always a number Postgres produced. It is exact as of `computedAt`, never extrapolated, and it is never rounded or estimated.

## The first request after a cold start

This is the part a cache cannot fix. There is no cached value and Postgres may be cold, so that one request would pay the full cost: 0.25 - 0.41 s if the buffer cache is warm, 16.7 s if it is not (measured, category count).

Three ways to handle it. **A** and **B** are the choice; **B+** is B with the sharp edge filed off. **B+ is the decision** (owner, 2026-12-11): A spends the cold cost on the visitor, and the visitor is the person the change exists to keep, with the worst case landing on whoever arrives right after a deploy. B+ pays that cost in a background job nobody waits on, and the only thing a cold visitor loses is a total, which the feed already renders as not counted.

**A. Block on the miss.** Every request gets a number. The first request per filter set per window pays 0.25 - 16.7 s; everyone else gets a hit. With ~20 filter sets in real use that is at most 20 slow requests per window, and one per set per 120 s afterwards.

**B. Never block.** On a total miss, compute in the background and answer `totalCount: null`; the next visitor to that filter set gets the number. Every request stays fast. The cost is that the first visitor for a filter set, and anyone arriving after a 900 s gap, sees no total at all. This is a visible change to what a visitor sees, which is why it is not my call to make.

**B+. Never block, and warm the popular sets on a schedule.** Same as B, plus a scheduled job that recomputes the most-requested filter signatures every 5 minutes into the same keys. "No total" then only happens for a filter set nobody precomputed. The staleness ceiling becomes the 5 minute interval rather than 120 s.

The warm list is built from real traffic, not a guess: every request increments a counter per signature and records the signature in a registry key, and the job warms the top N by count. A miss is logged with its signature so cold sets can be seen and added. That is the chosen option.

## Stampede

`src/lib/cache/singleFlight.ts` no longer coalesces: it is a per-call pass-through, because a promise created by one Cloudflare request cannot be awaited by another. So N concurrent misses would run N counts. The design uses a short Redis guard instead: `incr` on `cc:v1:countlock:{filterSignature}` with a 10 s TTL; the caller that gets 1 computes, the others serve stale or null. `docs/cache-coalescing.md` still describes the old coalescing behaviour and is now wrong; it should be corrected in the same PR that implements this.

## What this does not fix

- **A cold Postgres.** The count still reads 54 MB of index plus tens of thousands of heap pages. A cache moves that cost off the request path, not out of the database.
- **The missing index.** `is_active`, `status` and `source_type` are not covered together by any index, so every exact count pays heap fetches. A covering index would make the cold count fast and is a separate decision, with a write-amplification cost on ingest that the ingestion path would feel on every upsert.

## Rollout

A flag, default off, the way `SHARED_RESPONSE_CACHE_ENABLED` and `SIGNED_IN_CACHE_FLAG` work: `FEED_COUNT_CACHE_ENABLED`, strict `"true"`. Off means the current behaviour exactly. On with no Upstash credentials means the no-op adapter, so nothing caches and nothing breaks. Measure the flag-on build before flipping the default, and keep the fallback to a direct count one line away.

## Implementation, if approved

- `src/lib/cache/feedCountCache.ts` — key building, read/write, windows, the `incr` guard, the miss log and the warm registry.
- `src/app/api/jobs/count/route.ts` — `GET`, filters in, `{ n, computedAt }` out, `Cache-Control: no-store` (the Redis entry is the cache). Never blocks: a miss returns `n: null` and computes in the background.
- The callers that still count, wired to it: the globe drawer (`JobRadarGlobe.tsx:570`), `/api/jobs/top10:349`, and the feed fallback in `service.ts`. Each keeps working when the route answers `null`.
- `src/app/api/cron/feed-count-warm/route.ts` — warms the most-requested signatures every 5 minutes.
- `src/lib/cache/__tests__/feedCountCache.test.ts` — key is page-independent; identity independence; stale-serve; miss with no value returns null; a failed count never overwrites a good value.
- `docs/cache-coalescing.md` — correct the coalescing claim.

Open question for the owner of this work: whether the globe drawer and top-10 are worth the machinery at all, or whether the cheaper fix on each is to stop showing a number, as the feed already does. The cache is only worth building if a total on those surfaces is worth keeping.
