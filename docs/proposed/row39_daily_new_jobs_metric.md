# Row 39: daily new jobs metric contract (PROPOSED, unwired)

Status: proposal only. `src/lib/jobs/dailyNewJobsMetricContract.ts` is a pure module with synthetic fixture
tests (`src/lib/jobs/__tests__/dailyNewJobsMetricContract.test.ts`). Nothing imports it. `/api/stats`, the
landing pill, ingestion and migrations are unchanged. **Fixture numbers are not live job counts.**

## What is counted today

| Surface | Code | Window | Filter | Unit |
|---|---|---|---|---|
| Landing pill ("retained today") | `src/lib/api/retainedJobsToday.ts` | IST midnight (incl.) to query start (excl.) | none: inactive and hidden rows count | raw `public.jobs` rows by `created_at` |
| Historical visible-listing model | `src/app/api/stats/__tests__/jobIdentityForDailyCount.test.ts` | UTC date | `jobs_public`, active, not hidden source | rows by `created_at` |

Note: the row 39 brief describes the public count as "active created rows since UTC midnight". On current
main the live helper is IST-windowed and has no active filter (see `retainedMetricIdentityContract.test.ts`).
The contract below takes an explicit window, so either boundary can be chosen; that choice is still open.

## Evidence the contract relies on (already in the repo)

- `created_at` is never written by either ingestion path (Python `db_columns`, `scripts/ingest.ts` row
  payload), so a refresh keeps its first-seen time. Proven in `jobIdentityForDailyCount.test.ts`.
- `discovered_at` is insert-only: `scripts/ingest.ts` deletes it from update payloads (line ~479) and the
  Python `db_columns` set does not contain it. The daily digest uses it as "new job" time.
- `(source_id, source_job_id)` and `apply_url` are unique indexes, so a resent identity cannot add a row.
- `dedupe_hash` is advisory and `jobs_public` has no DISTINCT: there is no canonical role identity today.

## Definitions

All window tests are `startInclusive <= t < endExclusive` on absolute instants (UTC ISO strings).

- **Fetch observation**: one listing seen in one source run in the window. Repeats count.
- **Update**: a fetch observation of a `(source_id, source_job_id)` whose row already existed, either
  created before the window or already created earlier in the same window. Never a new job.
- **Visible listing created**: an active (`is_active` and `status = 'active'`) row whose `created_at` is in
  the window. This is the current visible-listing model.
- **Retained arrival**: a visible listing created whose canonical role has no earlier row of any status.
- **Cross-board duplicate**: a visible listing created whose canonical role already has a live row on a
  different `source_id`.
- **Repost**: a visible listing created whose canonical role existed before, but not live on another board
  (it expired, or it returns on the same board under a new `source_job_id`).

Invariant: `visible listings created = retained arrivals + cross-board duplicates + reposts`. The last two
terms are exactly what the current visible-listing count over-counts as "new".

`canonicalKey` is an input. With no canonical rule (`null`), a row is never collapsed with another: it is its
own retained arrival. The contract does not invent a dedupe rule.

## Where the current visible-listing count is wrong (fixtures)

- Same role on Greenhouse and Lever on the same day: visible = 2; contract = 1 arrival + 1 cross-board duplicate.
- Role expired on 20 Nov, reposted under a new id on 25 Nov: visible = 1; contract = 0 arrivals + 1 repost.

## Remains unverified

- No canonical role key exists. Whether `dedupe_hash` (or anything) is a reliable canonical key is unproven.
- Observation data: ingestion does not persist per-run fetch observations, so `fetchObservations` and
  `updates` cannot be computed from production today without new logging.
- Order: ties are broken by `created_at` then `id`; a real implementation needs a deterministic, agreed order.
- Expired-then-reactivated on the same row is a refresh (same identity), not a repost; not separately measured.
- Hidden-source filtering (`HIDDEN_SOURCE_TYPE`) is not modeled in the contract.
- IST vs UTC window for the public number is a product decision, not settled here.
- Nothing here was run against production; no live count is claimed.
