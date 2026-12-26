-- Resumable per-board cursor (26 Dec 2026). One mutable row per board: where the next visit starts, when the current
-- pass began, whether every resumed visit's boundary re-read matched, and the last page read so the next visit can
-- re-check the stitch. Kept out of job_fetch_evidence on purpose: that log is append-only and is the record of what
-- each visit read, not a place to keep moving state. Read and written by src/lib/ingestion/boardCursor.ts only when
-- INGEST_BOARD_CURSOR_PAGES is set; with the variable unset nothing reads or writes this table.
SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.board_read_cursor (
  source_type            text        NOT NULL CHECK (char_length(source_type) BETWEEN 1 AND 100),
  board                  text        NOT NULL CHECK (char_length(board) BETWEEN 1 AND 500),
  next_startrow          integer     NOT NULL DEFAULT 0 CHECK (next_startrow >= 0),
  pass_started_at        timestamptz,
  pass_visits            integer     NOT NULL DEFAULT 0 CHECK (pass_visits >= 0),
  pass_boundaries_ok     boolean     NOT NULL DEFAULT true,
  last_page_startrow     integer     CHECK (last_page_startrow IS NULL OR last_page_startrow >= 0),
  last_page_ids          text[],
  last_pass_verdict      text        CHECK (last_pass_verdict IS NULL OR char_length(last_pass_verdict) BETWEEN 1 AND 100),
  last_pass_finished_at  timestamptz,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_type, board)
);

COMMENT ON TABLE public.board_read_cursor IS
  'Per-board read position for boards read in slices. A partial visit closes nothing; a stitched pass verdict is recorded here and is not used by the close path.';

ALTER TABLE public.board_read_cursor ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.board_read_cursor FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.board_read_cursor TO service_role;

-- ============================================================================
-- ROLLBACK
-- Nothing else references this table; dropping it turns cursors off (loadBoardCursor reads a missing table as "read
-- the board whole"). Unset INGEST_BOARD_CURSOR_PAGES first so no run is mid-write.
-- DROP TABLE IF EXISTS public.board_read_cursor;
-- ============================================================================
