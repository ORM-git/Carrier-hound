# Design: signed-in shared cache for /api/jobs/search (Task 10, owner decision for #1152)

Owner decisions (4 Dec): keep `RANKING_POOL_VERSION` as the search data version, unchanged. Signed-in shared cache:
YES, behind its own flag, OFF.

## What is cached
Only the **user-independent ranked rows** of one search page, plus the paging facts that come from the same
query: `rows`, `hasNextPage`, `nextCursor`, `approximateTotalCount` and `totalCountScope`.
- `rows` are the jobs-table rows exactly as the DB query and the (user-independent) multi-word relevance sort
  returned them, before the per-company cap.
- Signed-in Free uses one entry per query, and signed-in Pro uses another (tier `free` / `pro`). Pro means
  `isPro && hasServiceKey`, the same rule as the Pro column set.
- The key reuses row 73's `buildResponseKey`, with schema version `search-rows-v1` (guest bodies use
  `search-response-v1`). Its parts are tier, country scope, data version (`RANKING_POOL_VERSION`), schema version and
  the full normalised query string (cursor, sort, filters, currency, exclusions).
- The stored value repeats tier, data version and schema version. A mismatch is a miss. The hard max age is 120 s,
  the same as row 73.

## What is recomputed after the read (never cached)
Everything after the rows run unchanged on every request, hit or miss:
- `matchScore` and `scoreRevision`, from **this** user's display answers;
- salary display currency (`?currency` or the user's preference);
- the per-company cap;
- company group ids (non-Pro);
- the masking of gated fields.

**Saved flags** are not part of the search response; the client merges them, so there is nothing to recompute.

## When the cache is bypassed
Each of these takes today's normal path:
- the flag is not exactly `"true"`, or `RANKING_POOL_VERSION` is unset;
- the request is a guest (row 73's guest cache handles guests; the two never share);
- `?id=` single-job requests;
- **eligibility filtering is active**: the user's own country list changes which rows are members, so the rows are
  not user-independent;
- any cache error.

## Leak risks and the test that covers each
| Risk | Guard | Test |
|---|---|---|
| A Pro entry served to Free or guest (unmasked columns) | tier in the key AND in the value; Pro only with the service key | tier isolation: Free, Pro and guest each miss the others' entries |
| User A's matchScore shown to user B | score is computed after the read; the store refuses any entry containing a per-user field | hit body for user B equals user B's flag-OFF body byte for byte; stored entries contain no `PER_USER_FIELDS` |
| User A's country eligibility deciding user B's rows | bypass whenever eligibility filtering is active | eligibility-on request never reads or writes |
| Stale data after an ingest wave | data version in key and value; 120 s max age | invalidation and max-age tests (row 73 helpers) |
| Cache outage breaks search | every get/set error is a miss; store errors are swallowed | failure test: same body as OFF |
| Flag OFF changes something | no cache call at all when OFF | OFF (unset, `""`, `TRUE`, `1`): zero cache calls, same body |

## Rollback
Unset `SIGNED_IN_SHARED_CACHE_ENABLED`. Entries expire within 120 s and are never read once the flag is off.
