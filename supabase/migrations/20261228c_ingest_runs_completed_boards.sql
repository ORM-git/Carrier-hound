-- The positive half of board coverage (28 Dec 2026): which boards a run read COMPLETE.
--
-- Why: the per-source staleness rule needs to know, per board, how often it has been read whole and with what gaps -
-- "at least 3 complete reads with a mean gap under 48h" classifies a board as healthy, and everything else stays on
-- the 168h window. Nothing in the database records that. `ingest_runs.blocked_boards` (20261221a) names the negative
-- half, the boards a run lost; there was no equivalent for the boards it read and could prove whole, so the rule could
-- only be computed if every board were assumed slow or assumed healthy. Those two assumptions are not close: the same
-- rule expires 71,121 rows with every board slow and 474,334 with every board healthy.
--
-- Shape, deliberately the same as blocked_boards: a JSONB array of {name, type, source_id, reason}, where `reason` is
-- the completeness reason the fetch-evidence row already recorded (`all_pages_ok_total_matches`,
-- `single_response_source`). Absent means the run wrote no completed list (a run that cannot say); an empty array means
-- it looked and completed nothing. A reader must not treat those as the same thing, which is the trap the
-- blocked_boards comment already documents.
--
-- THE HISTORY STARTS THE DAY THIS SHIPS. No row written before it carries the list, so the first honest computation of
-- a board's read cadence is about a week after the first run with this column. Until then every board reads as
-- "unproven cadence" and keeps the long window, which is the safe direction and not a bug to be worked around.
--
-- Expand-only: one nullable column, no default, no rewrite of existing rows.
-- Rollback (quoted, never executed by this migration):
--   ALTER TABLE public.ingest_runs DROP COLUMN IF EXISTS completed_boards;

ALTER TABLE public.ingest_runs
  ADD COLUMN IF NOT EXISTS completed_boards JSONB;

COMMENT ON COLUMN public.ingest_runs.completed_boards IS
  'Boards this run read COMPLETE, as [{name,type,source_id,reason}] where reason is the completeness reason the fetch evidence recorded. Empty array means the run completed none; null means the row cannot say (written before 28 Dec 2026).';
