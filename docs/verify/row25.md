# Verify: row 25 (raw source snapshots, end to end behind RAW_SOURCE_SNAPSHOTS_ENABLED)

## What already existed in main (#910, merged 30 Nov) and was NOT rebuilt
Migration `supabase/migrations/20261130a_raw_source_snapshots.sql` (**NOT APPLIED**): immutable table, DB-computed
sha256 and length, 1 MiB CHECK, URL-secret CHECK, `record_raw_source_snapshot` (idempotent by hash),
`purge_raw_source_snapshots` (dry run by default). TS capture in `scripts/ingest.ts`, Python writer, retention cron
step. #951 and #989 were closed unmerged.

## What this PR adds
The missing writer path for the production Python pipeline: capture hook + per-source scope + wiring in
`run_ingestion.py`, report counts. No schema change, so **no new SQL**: the owner-run SQL is the existing 20261130a.

## Owner steps
1. Preflight (read-only). Expect 0 rows before applying:
   `SELECT to_regclass('public.raw_source_snapshots') AS tbl, to_regprocedure('public.purge_raw_source_snapshots(boolean,integer)') AS purge;`
2. Apply 20261130a (see `docs/raw-source-snapshots.md`, owner application steps). Rollback is at its end (irreversible: drops snapshots).
3. One bounded live run, one source, write mode: `RAW_SOURCE_SNAPSHOTS_ENABLED=true python -m scripts.scraper.run_ingestion --source <one-board-id> --write-to-database --max-rows 50 --no-expire`
   Expected report: `"raw_snapshots": {"written": N}` with N >= 1. Re-run the same source: `{"duplicate": N}` (same bytes)
   or a mix with `written` (the board changed).
4. Retention dry run (read-only effect): `SELECT * FROM public.purge_raw_source_snapshots(true, 1000);` expect 0 rows to delete on day 1.
5. Rollback without data loss: unset the flag.

## SELECT-only checks (owner, after step 3)
```sql
-- A. Rows and sources written in the last day.
SELECT count(*) AS rows, count(DISTINCT source_key) AS sources, max(payload_bytes) AS max_bytes
FROM public.raw_source_snapshots WHERE created_at > now() - interval '1 day';
-- PASS: rows >= 1, sources = number of sources in the run, max_bytes <= 1048576.

-- B. Hash integrity: the stored hash matches the stored bytes (the DB CHECK should make this 0).
SELECT count(*) AS hash_mismatch FROM public.raw_source_snapshots
WHERE payload_sha256 <> encode(sha256(payload), 'hex') OR payload_bytes <> octet_length(payload);
-- PASS: 0.

-- C. Dedupe: no two rows share (source_key, external_job_id, hash).
SELECT count(*) AS duplicate_groups FROM (
  SELECT 1 FROM public.raw_source_snapshots GROUP BY source_key, coalesce(external_job_id, ''), payload_sha256 HAVING count(*) > 1) d;
-- PASS: 0.

-- D. Redaction: no stored URL carries a credential-looking parameter or userinfo.
SELECT count(*) AS leaked_urls FROM public.raw_source_snapshots
WHERE source_url ~* '[?&][^=&]*(key|token|secret|sig|auth|pass|session|cookie|credential|app_id)[^=&]*=' OR source_url ~ '://[^/]*@';
-- PASS: 0.

-- E. Retention bound.
SELECT count(*) FILTER (WHERE retention_expires_at > fetched_at + interval '180 days' OR retention_expires_at < fetched_at + interval '1 day') AS out_of_bounds
FROM public.raw_source_snapshots;
-- PASS: 0.
```

## Live run status
needs deploy + owner SQL (nothing is visible on public pages; the feature is ingestion-side behind an OFF flag).

## Owner question
Bodies are stored byte-for-byte; only URLs are redacted. A source whose JSON body echoes a token would store it.
None of the wired ATS APIs (greenhouse, lever, ashby, smartrecruiters, workday) is known to echo request credentials, but
this is not proven per source. Accept, or add a per-source body deny-list (that would break byte-faithfulness)?
