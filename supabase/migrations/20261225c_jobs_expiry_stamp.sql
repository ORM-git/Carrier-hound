-- ============================================================================
-- Migration: 20261225c_jobs_expiry_stamp.sql
-- Purpose:   Record WHY a job row was expired, at the moment it is expired.
--
--            520,854 rows reach their expiry date on 29 Dec 2026. The cleanup's guarded gate means some of those rows
--            will be expired on evidence and some will be shielded and fall through to the age rules - a mix of
--            reasons by design. Until now the reason was computed in decideExpiry and only written to the log, so
--            after the drop there is no way to tell a row that went honestly from one that was lost.
--
--            Both columns are nullable and there is NO backfill: a row that has already gone has no reason to record,
--            and inventing one would be worse than the gap.
--
--            `expiry_reason` holds the bucket decideExpiry's reason falls into (scripts/cleanup.ts, expiryReasonBucket):
--            'unseen', 'max-age' or 'expires_at'. The full sentence - which carries the row's dates and the read
--            verdict - stays in the run log; the column is what makes the drop countable.
--
--            `expiry_reason` was FOUND LIVE on 2026-12-25 with no migration behind it: the SQL lane read it off
--            public.jobs, type text, while `schema.generated.sql` does not contain it and nothing in the repo wrote to
--            it. It is kept exactly as it is - `if not exists` means this file adds nothing for that column - and the
--            column comment below is the only record of where it came from. `expired_at` genuinely did not exist.
--
-- Status:    APPLIED 2026-12-25 - ledger sha256 f80ae93fb4333830caab5cf086e1824ed95fec8c1018390662cbb4adeb335baa
--            The earlier revision said NOT APPLIED and was true when it was written:
--            the file was applied afterwards and recorded in public.schema_migrations
--            under that sha. The only thing wrong here was the header.
-- Rollback:  drop index if exists public.jobs_expired_at_idx;
--            alter table public.jobs drop column if exists expired_at;
--            -- expiry_reason is NOT dropped on rollback: it existed before this migration, and dropping a live column
--            -- to make the rollback tidy would destroy data this file never created.
-- ============================================================================

alter table public.jobs add column if not exists expired_at timestamptz;
alter table public.jobs add column if not exists expiry_reason text;

comment on column public.jobs.expired_at is
  'When the cleanup expired this row. NULL for rows expired before 2026-12-25 and for rows that were never expired.';
comment on column public.jobs.expiry_reason is
  'Which rule expired the row: unseen | max-age | expires_at. Set by scripts/cleanup.ts in the same update that sets status = expired. This column was found live on 2026-12-25 with no migration behind it, and nothing wrote to it before the cleanup stamp, so every value in it is NULL until then.';

-- The 29/30 Dec split reads by this column over a corpus in the hundreds of thousands. Concurrently, so the index does
-- not block the ingest run that is filling the table right now.
create index concurrently if not exists jobs_expired_at_idx on public.jobs (expired_at) where expired_at is not null;
