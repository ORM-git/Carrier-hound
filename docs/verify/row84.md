# Verify: row 84 (benefits, why-join, recruiter, easy-apply on job detail)

Flag: `SUPPLEMENTAL_JOB_FIELDS_ENABLED` (server, strict `"true"`, default OFF). No SQL: the fields are derived at read
time from the stored description (`jobs.description` / `job_descriptions.description_text`).

## What changes
- OFF (default): nothing. `withSupplementalFields` returns the same object; the `/api/jobs/pro?id=` body is byte-identical.
- ON: the Pro single-job response gains `job.supplemental = { contractVersion, benefits, whyJoin, recruiter, easyApply }`,
  each `{ value, reason }`. No screen reads it (no UI/UX change).
- `recruiter` and `easyApply` are always `null` with reason "no source-supplied structured ... field": no adapter maps one today.

## Steps (owner, after deploy)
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

## Database
None needed. No read-only SQL is required for this row.
