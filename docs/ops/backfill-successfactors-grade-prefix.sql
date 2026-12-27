-- SuccessFactors grade prefixes on the PayU board (successfactors:careers.payu.in).
--
-- "P2 Associate Manager - Partnership - SMB Lending" is a payroll band in front of the job's name, not part of it.
-- The ingest now strips it at the adapter (scripts/adapters/successfactors.ts), which fixes every row the board
-- reports from now on. This is the past: rows already stored keep the prefix until they are rewritten.
--
-- NOT RUN. Owner SQL needs the owner's order for the specific statement; this file exists so the count and the
-- update can be read before anything is applied.
--
-- The vocabulary mirrors SF_GRADE_NEXT_WORDS in scripts/utils/sanitizer.ts, so the backfill and the adapter cannot
-- disagree. The word after the prefix decides: a role or a seniority qualifier means a grade, anything else
-- ("P6 EPPM Developer") means a product code and is left alone.
--
-- Postgres spells the word boundary \y; \b matched nothing here and read as zero rows.

-- 1. Count first. Measured 15 Dec 2026: 40 rows. The 41st on this board is 'P3 - P3 Video Editor & Visualizer',
--    which the rule deliberately leaves alone because the token after the prefix is not a word.
select count(*) as rows_to_strip
from jobs
where is_active
  and source_id = 'successfactors:careers.payu.in'
  and title ~* '^P[0-9]+\s+(manager|engineer|developer|analyst|lead|director|specialist|consultant|associate|assistant|deputy|head|officer|executive|architect|designer|administrator|coordinator|technician|mechanic|intern|sales|senior|junior|key|principal|staff|chief)\y';

-- 2. The strip itself.
update jobs
set title = regexp_replace(title, '^P[0-9]+\s+', '')
where is_active
  and source_id = 'successfactors:careers.payu.in'
  and title ~* '^P[0-9]+\s+(manager|engineer|developer|analyst|lead|director|specialist|consultant|associate|assistant|deputy|head|officer|executive|architect|designer|administrator|coordinator|technician|mechanic|intern|sales|senior|junior|key|principal|staff|chief)\y'
returning id, title;
