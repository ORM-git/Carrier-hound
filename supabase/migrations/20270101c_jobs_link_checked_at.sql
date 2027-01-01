-- 20270101c_jobs_link_checked_at.sql
-- Status: NOT APPLIED - staged for the keeper. Record after applying:
--   node scripts/record-migration.cjs 20270101c_jobs_link_checked_at
--
-- Row 173 (1 Jan 2027): dead job links carried as active.
--
-- jobs.link_checked_at: when the dead-link pass last asked for the row's page. The pass had nowhere to record that it
-- had looked, so it read the same 500 oldest-seen rows every day: a page that answers, or a site that refuses us, stayed
-- at the front of the queue. NULL means never checked, and those rows are read first.
--
-- NOT IN THIS FILE: production's jobs_expiry_reason_check allows only NULL, 'unseen', 'max-age' and 'expires_at' (read on
-- 1 Jan 2027). It must be widened to allow 'dead-link' before any code writes that reason, so run that first. The SQL
-- lane applies it. The pass starts writing the reason once this column exists; if the constraint still refuses the value
-- then, the pass closes the row without a reason, as it does today, and says so.
--
-- Each statement runs on its own, with no transaction wrapper. Adding a nullable column without a default is a catalogue
-- change: no table rewrite and no scan. No index: one daily read over six small sources uses the column.
--
-- Rollback (quoted, never executed by this migration):
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS link_checked_at;

ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS link_checked_at timestamptz;

COMMENT ON COLUMN public.jobs.link_checked_at IS
  'When scripts/expire-dead-links.ts last requested this row''s apply_url. NULL: never checked.';
