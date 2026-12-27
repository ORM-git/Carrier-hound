# Verify: row 84 (benefits, why-join, recruiter, easy-apply on job detail)

Flag: `SUPPLEMENTAL_JOB_FIELDS_ENABLED` (server, strict `"true"`, default OFF). benefits / why-join are derived at read
time from the stored description. recruiter / easy-apply come only from the stored columns `jobs.recruiter` /
`jobs.easy_apply` (proposal `docs/proposed/executable/20261204g_job_supplemental_structured_columns.sql`, owner runs it).

## Source check (4 Dec, read-only, main)
- Lever (`scripts/adapters/lever.ts` `LeverJob`, `scripts/fixtures/lever-response.json`): fields are id, text, hostedUrl,
  applyUrl, createdAt, categories.*, description(Plain), workplaceType, salaryRange, salaryDescription. **No recruiter
  and no easy-apply field.** Lever source stays null, reason "no source-supplied structured ... field".
- Ashby (`scripts/adapters/ashby.ts` `AshbyJob`, `scripts/fixtures/ashby-response.json`): id, title, location,
  secondaryLocations, department, isRemote, isListed, workplaceType, publishedAt, jobUrl, applyUrl, descriptionHtml/Plain,
  compensation. **No recruiter and no easy-apply field.** Ashby source stays null with the same reason.
- No other adapter maps either field. The write path exists so a future adapter field lands in the column; nothing is inferred.

## What changes
- OFF (default): nothing. `withSupplementalFields` returns the same object; the `/api/jobs/pro?id=` body is byte-identical.
- ON: the Pro single-job response gains `job.supplemental = { contractVersion, benefits, whyJoin, recruiter, easyApply }`,
  each `{ value, reason }`. No screen reads it (no UI/UX change).
- `recruiter` and `easyApply` are `null` with reason "no source-supplied structured ... field" unless the stored column
  holds a value. Today no adapter writes one, so they are always null.
- Ingestion (flag ON and columns present, probed): writes `recruiter` / `easy_apply` from the adapter's structured value,
  else NULL. Flag OFF or columns missing: the upsert payload is unchanged.
- Detail read (flag ON): one extra `select recruiter, easy_apply` by id. Any error (column missing) = no structured
  value (fail closed); the detail response still returns.

## Steps (owner, after deploy)
0. Run the 20261204g SQL (preflight expects 0 rows, verification expects 2 rows). Order does not matter for safety:
   the flag ON without the SQL only logs a warning at ingestion and returns null recruiter/easyApply on detail.
1. Deploy with the flag unset. Run `node docs/verify/row84.check.mjs` (2 GETs, public, no login). Expect 4 PASS lines.
2. In a Pro session, open any job whose description has a `Benefits:` heading followed by bullets. In devtools, the
   `/api/jobs/pro?id=<id>` response must have **no** `supplemental` key (flag OFF).
3. Set `SUPPLEMENTAL_JOB_FIELDS_ENABLED=true` on the host, redeploy, repeat step 2:
   - `supplemental.benefits.value` equals the bullet texts under the heading, in order.
   - A job with no such heading: `benefits.value === null` and `benefits.reason` is non-empty.
   - `recruiter.value === null`, `easyApply.value === null`, both with a reason.
   - The page looks exactly as before.
4. Unset the flag to roll back (no data to clean up).

## Expected result
Step 1 PASS x4. Step 3 as listed. Anything else is a FAIL.

## Live run status
needs deploy (the feature is server-side behind an OFF flag and only in an authenticated Pro response).

## Database (owner, read-only, after SQL + flag ON + one ingestion run)
```sql
SELECT count(*) FILTER (WHERE recruiter IS NOT NULL)  AS recruiter_set,
       count(*) FILTER (WHERE easy_apply IS NOT NULL) AS easy_apply_set,
       count(*) FILTER (WHERE source IN ('lever','ashby') AND (recruiter IS NOT NULL OR easy_apply IS NOT NULL)) AS lever_ashby_set
FROM public.jobs;
```
Works: all three are **0** (no adapter maps a structured field). Any non-zero value is a FAIL (a value was fabricated)
until an adapter that maps such a field is merged.
