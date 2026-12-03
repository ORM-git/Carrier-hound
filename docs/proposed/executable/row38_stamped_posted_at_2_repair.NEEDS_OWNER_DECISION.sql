-- Row 38 historical repair, step 2 (apply). NOT APPLIED. NEEDS AN OWNER DECISION first:
-- the step-1 heuristic cannot distinguish a stamped ingestion time from a genuine same-instant
-- source date, so running this trades "some wrong dates" for "some real dates nulled". Approve
-- only after reviewing the step-1 sample (1c). Prerequisite: step-1 check 1e must report
-- posted_at is_nullable = YES, or the NULLing below cannot work.
--
-- Order: create the private backup table, then run the backup and the repair in ONE transaction
-- with a count check between them; if the check fails everything rolls back and nothing changes.
-- Rollback (only after COMMIT): UPDATE public.jobs j SET posted_at = b.posted_at
--   FROM public.r38_posted_at_repair_backup b
--   WHERE b.id = j.id AND j.posted_at IS NULL;

-- A) Backup table: private (RLS on, no anon/authenticated privileges), one row per repaired job.
--    Created empty; the transaction below fills it. Safe to run twice.
CREATE TABLE IF NOT EXISTS public.r38_posted_at_repair_backup (
  id            uuid PRIMARY KEY,
  posted_at     timestamptz,
  first_seen_at timestamptz
);
ALTER TABLE public.r38_posted_at_repair_backup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.r38_posted_at_repair_backup FROM PUBLIC, anon, authenticated;

BEGIN;

-- B1) Snapshot every row that will change. Idempotent: NOT EXISTS skips rows already backed up,
--     so a retried run tops up instead of duplicating (PRIMARY KEY would reject a duplicate anyway).
INSERT INTO public.r38_posted_at_repair_backup (id, posted_at, first_seen_at)
SELECT j.id, j.posted_at, j.first_seen_at
FROM public.jobs j
WHERE j.posted_at IS NOT NULL
  AND j.first_seen_at IS NOT NULL
  AND abs(extract(epoch FROM (j.posted_at - j.first_seen_at))) <= 5
  AND NOT EXISTS (SELECT 1 FROM public.r38_posted_at_repair_backup b WHERE b.id = j.id);

-- B2) Count check: the backup must cover every row matching the repair WHERE, else abort
--     before any UPDATE. (>= because a prior partial run may have left extra backed-up rows.)
DO $$
DECLARE
  v_backup integer;
  v_target integer;
BEGIN
  SELECT count(*) INTO v_backup FROM public.r38_posted_at_repair_backup;
  SELECT count(*) INTO v_target
  FROM public.jobs j
  WHERE j.posted_at IS NOT NULL
    AND j.first_seen_at IS NOT NULL
    AND abs(extract(epoch FROM (j.posted_at - j.first_seen_at))) <= 5;
  IF v_backup < v_target THEN
    RAISE EXCEPTION 'row 38 repair: backup covers % of % matching rows; aborting before any UPDATE', v_backup, v_target;
  END IF;
END $$;

-- B3) The repair itself: only backed-up rows, same WHERE. Nothing else changes.
UPDATE public.jobs j
SET posted_at = NULL
WHERE j.posted_at IS NOT NULL
  AND j.first_seen_at IS NOT NULL
  AND abs(extract(epoch FROM (j.posted_at - j.first_seen_at))) <= 5
  AND EXISTS (SELECT 1 FROM public.r38_posted_at_repair_backup b WHERE b.id = j.id);

COMMIT;
