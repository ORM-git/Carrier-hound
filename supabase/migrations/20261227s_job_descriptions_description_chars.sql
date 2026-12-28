-- ============================================================================
-- Migration: 20261227s_job_descriptions_description_chars.sql
-- Status:    APPLIED 2026-12-27 - ledger sha256 22c54053b5b785c143c8c36663ce5984131eeaac64378fc12137a07935b62a5b
--            The earlier revision said NOT APPLIED and was true when it was written:
--            the file was applied afterwards and recorded in public.schema_migrations
--            under that sha. The only thing wrong here was the header.
--   node scripts/record-migration.cjs 20261227s_job_descriptions_description_chars
--
-- One column: how long a stored body is, without the body.
--
-- WHY. A signed-in feed load pays ~452ms (measured warm on build c53e1b142180, 27 Dec 2026) to read the
-- posting bodies for the 25 rows on the page, because the card needs to know whether a body exists and
-- whether it is a snippet or a complete posting. The text itself is only needed when a reader opens a
-- card, so the read belongs on the click, not on the page. It cannot move yet: `resolveDescriptionRead`
-- tells "snippet" from "complete" by the body's LENGTH (`DESCRIPTION_SNIPPET_FLOOR` = 400), and
-- `job_descriptions` stores no length - only the text. Without a scalar, deferring the read would make a
-- card say "no description" about a posting whose body exists, which is a worse lie than a slow page.
--
-- WHAT THIS IS. `description_chars`, the character length of `description_text`, written by the ingest at
-- the same time as the text (the body is already in hand there, so it costs nothing). Three-valued on
-- purpose: NULL means not measured yet, 0 means measured and empty, N means measured. A reader falls back
-- to reading the text for any row whose value is NULL, so a partially backfilled table behaves exactly as
-- it does today - the column can be added, written going forward and backfilled at leisure, and the
-- feature that reads it is correct at every point along the way.
--
-- NO DEFAULT, deliberately. `DEFAULT 0` would collapse "not measured" into "empty" and turn every row the
-- backfill has not reached into a card that claims the posting has no body.
--
-- NO INDEX. The read is `job_id IN (25 ids)` and the primary key on `job_id` serves it; an index on this
-- column would never be used by it and would cost the ingest.
--
-- NO CHECK. Adding one scans 793,394 rows under a lock to validate values we write ourselves. If one is
-- wanted later, add it NOT VALID and validate separately.
--
-- NO STORED GENERATED COLUMN. A generated column rewrites the whole table under an exclusive lock when it
-- is added - an outage-shaped migration for a latency win. (Same lesson as `listed_at`.)
--
-- NO BACKFILL HERE. A table-wide UPDATE in a migration is the outage this file avoids; the backfill is a
-- script that pages by job_id in batches.
-- ============================================================================

ALTER TABLE public.job_descriptions ADD COLUMN IF NOT EXISTS description_chars INTEGER;

COMMENT ON COLUMN public.job_descriptions.description_chars IS
  'Length of description_text in UTF-16 code units - the value JavaScript''s String.length returns, written by the ingest and the backfill at the same time as the text. Not PostgreSQL length(), which counts characters: the two differ by one per astral character, and every reader of this column is JavaScript. NULL means not measured yet: readers fall back to reading the text itself, so a partially backfilled table behaves exactly as it did before the column existed. 0 means measured and empty.';

-- ---------------------------------------------------------------------------
-- ROLLBACK
-- -------
-- The only change this file makes is one nullable column and its comment, so
-- the undo is one statement - drop what was added:
--   ALTER TABLE public.job_descriptions DROP COLUMN IF EXISTS description_chars;
-- Nothing else references the column: no index, no constraint, no default, no
-- view and no generated expression. Dropping it returns every reader to
-- reading the text itself, which is exactly the behaviour before this file -
-- a NULL is already read that way, so there is no partial state to unwind.
-- The cost of the undo is the backfill, not the schema: the batched script has
-- written lengths for some rows by the time anyone would roll this back, and
-- those lengths are lost with the column. They are derived from text that
-- stays in place, so the backfill can be run again after a re-apply.
