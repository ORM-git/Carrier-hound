# Verify: row 29 (sponsorship, citizenship, clearance, work authorisation as stated)

Flag: `WORK_AUTH_REQUIREMENTS_ENABLED` (server, strict `"true"`, default OFF).
SQL: `docs/proposed/executable/20261204e_job_work_authorization_requirements.sql` (owner applies; NOT applied).

## Behaviour
- OFF: `/api/jobs/pro` single-job body byte-identical (same object); ingestion makes no extra probe or write.
- ON, Pro job detail: `job.workAuthorizationRequirements = {version, sponsorship, citizenship, clearance, workAuthorization}`.
  Each field: `stated_yes` / `stated_no` / `requirement_stated` with the exact sentence in `quotes`, or `status: null`
  with `reason` ("not stated", or ambiguous wording / statements disagree, `ambiguous: true`).
- ON, ingestion: writes `work_authorization_requirements` only when the 20261204e column exists.
- Never used by search, feed, ranking, filters or eligibility (test-pinned): it cannot remove a job. No screen reads it.

## Steps (owner)
1. Now or after deploy: `node docs/verify/row29.check.mjs` (2 GETs). Expect 2 PASS (nothing leaks to guests).
2. Needs deploy + flag: set `WORK_AUTH_REQUIREMENTS_ENABLED=true` on the web host, redeploy, open one Pro job detail
   as a Pro user and check the network response has `workAuthorizationRequirements` with 4 fields. (Signed in: not scripted.)
3. Apply 20261204e (preflight first; expect 0 rows). Set the flag on the ingest runner, run one ingest, then the SQL below.
4. Rollback: unset the flag (web and ingest); SQL rollback is at the end of the migration file.

## Read-only SQL (owner, after step 3)
```sql
-- A. Honesty: a firm status always has a quote; a null status always has a reason.
SELECT f AS field,
       count(*) FILTER (WHERE w->f->>'status' IS NOT NULL) AS firm,
       count(*) FILTER (WHERE w->f->>'status' IS NOT NULL AND jsonb_array_length(w->f->'quotes') = 0) AS firm_without_quote,
       count(*) FILTER (WHERE w->f->>'status' IS NULL AND coalesce(w->f->>'reason','') = '') AS null_without_reason
FROM (SELECT work_authorization_requirements w FROM public.jobs
      WHERE work_authorization_requirements IS NOT NULL AND last_seen_at > now() - interval '1 day') t,
     unnest(ARRAY['sponsorship','citizenship','clearance','workAuthorization']) f
GROUP BY f ORDER BY f;
-- PASS: 4 rows, firm_without_quote = 0 AND null_without_reason = 0 on every row.

-- B. Silence stays silent: most jobs say nothing. A field "not stated" share below 50% means over-matching: FAIL, review.
SELECT f, round(100.0 * avg((w->f->>'reason' = 'not stated')::int), 1) AS pct_not_stated
FROM (SELECT work_authorization_requirements w FROM public.jobs WHERE work_authorization_requirements IS NOT NULL) t,
     unnest(ARRAY['sponsorship','citizenship','clearance','workAuthorization']) f GROUP BY f;

-- C. Spot check 20 firm quotes by eye.
SELECT id, title, work_authorization_requirements->'sponsorship' FROM public.jobs
WHERE work_authorization_requirements->'sponsorship'->>'status' IS NOT NULL LIMIT 20;
```
