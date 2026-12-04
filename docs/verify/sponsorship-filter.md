# Verify: Task 11, sponsorship filter (API only, flag OFF)

Owner decision for #1150 (4 Dec): a filter may use `stated_no`. Server side only. No UI control, no default use.

## Behaviour
- `GET /api/jobs/search?excludeSponsorshipNo=true` drops jobs whose posting STATES no sponsorship
  (`work_authorization_requirements->sponsorship->>status = 'stated_no'`, written by #1150).
- Only when `SEARCH_SPONSORSHIP_FILTER_ENABLED` is exactly `"true"` AND the parameter is exactly `true`
  AND the route reads the `jobs` table (service key). On `jobs_public` the parameter is ignored.
- Kept: unstated, ambiguous, stated_yes, and rows never extracted (column NULL). Only an explicit `stated_no` is removed.
- PostgREST clause: `or(status.is.null, status.neq.stated_no)`. The `is.null` branch is required because SQL `<>` drops NULL.
- Flag OFF (unset, "", "TRUE", "1"): the parameter is ignored and the body is byte-identical (test).

## Order of owner steps
1. Merge #1150 and apply `docs/proposed/executable/20261204e_job_work_authorization_requirements.sql` (owner runs SQL).
   Turning this flag ON before that column exists makes filtered searches fail with a PostgREST column error.
2. Turn `WORK_AUTH_REQUIREMENTS_ENABLED` ON (#1150) so ingestion writes the column; wait for an ingest wave.
3. Then, only if wanted, set `SEARCH_SPONSORSHIP_FILTER_ENABLED=true` and deploy. Nothing in the UI sends the parameter.
4. Rollback: unset `SEARCH_SPONSORSHIP_FILTER_ENABLED`.

## Read-only SQL (owner, SELECT only)
```sql
-- How many active jobs the filter would remove vs keep.
SELECT coalesce(work_authorization_requirements->'sponsorship'->>'status', '(null)') AS status, count(*)
  FROM public.jobs WHERE is_active AND status = 'active'
 GROUP BY 1 ORDER BY 2 DESC;
```
Expected: the `stated_no` count is the only number removed. Fails if the filtered search count drops by more than it.

## Live check
Needs deploy, migration and flag: the parameter has no effect today (flag OFF), so there is nothing to see live.
A plain GET of `https://careermonke.com/api/jobs/search?excludeSponsorshipNo=true` today should return the same job ids
as the same URL without the parameter (the flag is OFF). Not run: it proves nothing beyond the OFF test.

## Tests
`src/app/api/jobs/search/__tests__/sponsorshipFilter.test.ts` (4): stated_no excluded with unstated/ambiguous/yes/NULL kept;
param absent or not exactly `true` ignored; flag OFF byte-identical; no client source sends the parameter.
Mutation: clause without `is.null` ("unstated treated as no") fails the first test (run locally, reverted).
