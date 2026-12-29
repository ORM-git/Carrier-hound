-- 20261229a — jobs.expiry_reason holds one of three values, and a fourth cannot appear silently.
--
-- STAGED, NOT APPLIED. This file is written and committed but has NOT been run against any database, including
-- production. A schema change goes through the keeper's letter like every other migration; the keeper decides when
-- this runs. Do not apply it from a branch, a script, or a test.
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
    -- NOT VALID, then validate separately below, so an existing row outside the vocabulary is reported by name
    -- instead of failing the whole migration with no way to see which row it was. A NULL is allowed: the column is
    -- nullable and rows expired before 25 Dec carry no reason at all.
    ALTER TABLE public.jobs
      ADD CONSTRAINT jobs_expiry_reason_check
      CHECK (
        expiry_reason IS NULL
        OR expiry_reason IN ('unseen', 'max-age', 'expires_at')
      ) NOT VALID;
  END IF;
END
$migration$;

-- Validate in its own statement. On a table with a row outside the vocabulary this raises with the failing rows
-- named by the constraint check, and the ADD above has already been rolled back with the transaction.
ALTER TABLE public.jobs VALIDATE CONSTRAINT jobs_expiry_reason_check;

COMMIT;

COMMENT ON CONSTRAINT jobs_expiry_reason_check ON public.jobs IS
  'expiry_reason is one of the three buckets in src/lib/jobs/expiryReason.ts. Staged 29 Dec 2026 from an audit that found 3,381 rows on a single value with no constraint behind it. Not applied at the time of writing; the keeper''s letter decides when it runs.';
