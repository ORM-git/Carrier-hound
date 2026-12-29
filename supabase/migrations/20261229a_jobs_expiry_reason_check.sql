-- 20261229a — jobs.expiry_reason holds one of three values, and a fourth cannot appear silently.
--
-- STAGED, NOT APPLIED. This file is written and committed but has NOT been run against any database, including
-- production. A schema change goes through the keeper's letter like every other migration; the keeper decides when
-- this runs.
--
-- WHAT ACTUALLY PREVENTS AN ACCIDENT, so this header is not mistaken for a mechanism: applying needs a database
-- credential this branch does not carry, and no workflow in this repository applies migrations. The header is
-- documentation for a person reading the file; the credential and the absent apply step are the control. If someone
-- later adds a workflow that applies migrations, this file is unprotected from that moment and the header will not
-- have stopped anything.
--
-- WHY THE CONSTRAINT (audit, 29 Dec 2026):
--   The column comment defines three buckets — unseen, max-age, expires_at (src/lib/jobs/expiryReason.ts). Nothing in
--   the database enforced that. A read of production found 3,381 expired rows carrying exactly one value, 'unseen',
--   with no check constraint behind it, so a fourth value would land silently and the next audit would be reading a
--   vocabulary that no longer matches the code.
--
-- WHAT THIS FILE DOES NOT FIX, ON PURPOSE:
--   expiry_reason cannot say WHICH WRITER closed a row. The ingest's board sweep writes the constant 'unseen'
--   (INGEST_SWEEP_BUCKET) and cleanup writes a bucket derived from its own decision sentence, so an operator cannot
--   tell a swept-unseen close from a cleanup close by this column alone. Recording the writer needs a writer change
--   and a new value, which is a separate card; adding the value here without the writer would create a word nothing
--   writes.
--
--   An earlier reading of the same data claimed 2,435 of 2,436 recent expiries were date-driven while labelled
--   'unseen'. That reading was wrong and is struck: the ingest sweep writes expires_at = now in the same statement
--   that stamps the reason (scripts/ingest.ts:1653, :1758, :2038), so expires_at equals expired_at by construction
--   and cannot say which rule decided a row. 3,369 of 3,381 'unseen' rows match to the microsecond for that reason.
--   The 12 rows whose expires_at is LATER than expired_at are the only ones carrying information — a close before the
--   date arrived — and if that count grows, something is closing rows early.
--
-- WHY NOT VALID THEN VALIDATE, rather than one ADD CONSTRAINT:
--   Adding a validated constraint in one statement takes an ACCESS EXCLUSIVE lock on public.jobs and scans it under
--   that lock. jobs is the largest table in the product and the feed reads it constantly, so that scan blocks the
--   feed for its duration. Adding it NOT VALID takes SHARE UPDATE EXCLUSIVE for a moment - no scan, no blocking
--   readers - and the separate VALIDATE below scans under SHARE UPDATE EXCLUSIVE, which does not block reads or
--   writes. Same end state, and the expensive part no longer holds the table.
--
--   What the failure looks like: VALIDATE CONSTRAINT raises, and the message names the CONSTRAINT, not the row that
--   broke it. Finding that row is a separate SELECT against the three allowed values. This file does not claim
--   otherwise, and no comment here should be read as promising a row.
--
-- ROLLBACK:
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_expiry_reason_check;
--   Dropping it is safe: it forbids a value, it does not rewrite one.

BEGIN;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.jobs'::regclass
      AND conname = 'jobs_expiry_reason_check'
  ) THEN
    -- NOT VALID, then validate separately below: that keeps the scan off the ACCESS EXCLUSIVE path (see the header).
    -- A NULL is allowed - the column is nullable and rows expired before 25 Dec carry no reason at all - and the
    -- three buckets are the vocabulary in src/lib/jobs/expiryReason.ts.
    ALTER TABLE public.jobs
      ADD CONSTRAINT jobs_expiry_reason_check
      CHECK (
        expiry_reason IS NULL
        OR expiry_reason IN ('unseen', 'max-age', 'expires_at')
      ) NOT VALID;
  END IF;
END
$migration$;

-- Validate in its own statement, under SHARE UPDATE EXCLUSIVE. On a table with a row outside the vocabulary this
-- raises and names the constraint; the row is a separate SELECT. The ADD above rolls back with the transaction, so a
-- failed validate leaves no half-applied constraint behind.
ALTER TABLE public.jobs VALIDATE CONSTRAINT jobs_expiry_reason_check;

COMMIT;

COMMENT ON CONSTRAINT jobs_expiry_reason_check ON public.jobs IS
  'expiry_reason is one of the three buckets in src/lib/jobs/expiryReason.ts. Staged 29 Dec 2026 from an audit that found 3,381 rows on a single value with no constraint behind it. Not applied at the time of writing; the keeper''s letter decides when it runs.';
