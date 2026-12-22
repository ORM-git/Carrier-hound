-- Run explainability (21 Dec 2026): the counts behind ingest_runs.status, and the boards a run lost.
--
-- Why: a run that lost 32 boards and a run that lost none both read `success` in this table until 21 Dec, and the
-- counts that told them apart lived only inside per_source_counts JSONB, where nothing read them. Three nullable
-- columns put them where a reader - a person, the source-health gate, a query - can find them without knowing the
-- JSONB shape. The JSONB is kept and still written, so every existing reader is unaffected.
--
-- Expand-only: three nullable columns, no defaults that would rewrite existing rows, no destructive DDL.
-- Rollback (quoted, never executed by this migration):
--   ALTER TABLE public.ingest_runs DROP COLUMN IF EXISTS blocked_boards;
--   ALTER TABLE public.ingest_runs DROP COLUMN IF EXISTS total_warnings;
--   ALTER TABLE public.ingest_runs DROP COLUMN IF EXISTS total_failed;

ALTER TABLE public.ingest_runs
  ADD COLUMN IF NOT EXISTS total_failed   INTEGER,
  ADD COLUMN IF NOT EXISTS total_warnings INTEGER,
  ADD COLUMN IF NOT EXISTS blocked_boards JSONB;

COMMENT ON COLUMN public.ingest_runs.total_failed IS
  'Source-level failures this run recorded (summary.totalFailed). Null on rows written before 21 Dec 2026.';
COMMENT ON COLUMN public.ingest_runs.total_warnings IS
  'Source-level warnings this run recorded (summary.totalWarnings). Null on rows written before 21 Dec 2026.';
COMMENT ON COLUMN public.ingest_runs.blocked_boards IS
  'Boards turned away by a bot challenge this run, as [{name,type,kind,reason,firstSeen}]. Empty array means the run answered and lost none; null means the row cannot say (written before 21 Dec 2026).';
