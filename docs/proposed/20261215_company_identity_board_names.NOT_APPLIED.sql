-- Company identity: the 16 board-name companies, prepared for the owner to run ONE STATEMENT AT A TIME.
--
-- NOT APPLIED. Nothing here has been run. Read the section you are about to run, run the statement, read its
-- output, then move to the next one. Every pair is ordered so no row is ever left pointing at a deleted row.
--
-- WHAT THESE ARE. 1,039 active jobs in 16 companies whose name is the board's own display name rather than the
-- employer's: "Coupang Internal", "Home Chef (Internal Employees)", "SanMar-Internal", "LILT (Production)", and
-- so on. Fifteen of the sixteen are real employers whose board name carries the board's audience or environment;
-- one is a placeholder ("Emp 1", 2 rows) and one names no employer at all ("Internal Board - for Logistics
-- Hourly Paid Employees Only", 22 rows, no domain, opaque slug).
--
-- THE THING THAT MAKES THIS HOLD OR REVERT. The ingest resolves a board's company by slug: first the raw board
-- target, then the slug derived from the config's name for that board (scripts/ingest.ts getOrCreateCompany). So a
-- merge alone reverts on the next fire: delete the "Coupang Internal" row and the next fire sees no row at
-- target "coupanginternal", derives "coupang" from the name "Coupang Internal", and creates it again. Each merge
-- below therefore has a matching config edit in scripts/config/companies-scheduled.json, and the config edit must
-- land before (or with) the delete. The config edits are listed per company.
--
-- FOREIGN KEYS. jobs.company_id is ON DELETE SET NULL - a delete before the repoint silently orphans every row.
-- That is why the repoint is always statement 1 and the delete is guarded by a NOT EXISTS check. The profile
-- tables (company_profile_facts, _leadership, _news, _refresh_state) and company_boards cascade, so a delete takes
-- whatever profile data the board row had; none of the 16 has a company_boards row today (checked 15 Dec), so
-- nothing is lost there.
--
-- Employers that already exist, with domains, checked live on 15 Dec:
--   Coupang                         55bc16ac-b0eb-4246-b3b2-1ef6e5cae11d  coupang.jobs      699 rows
--   Home Chef                       6d4afbd3-d584-4a31-a4ed-254665addc53  homechef.com       45
--   SanMar- External                f3b7627c-b2c4-459d-957c-f6a78d0cb6b2  sanmar.com         34  (the employer row; renamed below)
--   VEGA Americas                   877372be-8dac-431e-bc22-20d8c0fc3ab9  vega.com           34
--   Lilt Corporate                  1ac4faa0-63f7-47ef-a596-d0666ca5fcac  lilt.com           23  (the employer row; renamed below)
--   Toshiba Global Commerce Solutions 71f2046a-1cf2-4276-b840-061f6369e154 commerce.toshiba.com 95 (no second row: rename only)
--   Arion Care                      cb35078b-213b-4f1e-9eb0-edb2cd399149  arioncare.com      94  (rename only)
--   PhyNet Dermatology              4da80a95-1c17-4db6-8648-2fbe62cc73df  phynet.com         76  (rename only)
--   Backblaze                       401b15dc-ecca-4945-acb8-6cda03a969b4  backblaze.com      33  (rename only)
--   Bluestaq                        fe6f289a-7444-420a-919c-ead30d5b6866  bluestaq.com       15  (rename only)
--   Jumia                           1cce1bd7-23c1-413c-bdf6-1949182c5af6  group.jumia.com    13  (rename only)
--   Enshored                        67cd46ba-e6e7-43b8-9fbb-a5d8b903a6a3  enshored.com        8  (rename only)


-- =====================================================================================================
-- MERGE 1 of 5: Coupang Internal (435 rows) -> Coupang
-- Config: scripts/config/companies-scheduled.json, greenhouse board coupanginternal, name "Coupang Internal"
--         -> "Coupang"  (derived slug "coupang" then resolves to the employer row)
-- =====================================================================================================

-- 1a. Before: what will move.
select count(*) as active_rows_to_move from jobs
where company_id = '517e4888-e60d-458b-a9b6-a49ddfc8b9c8' and is_active;
-- expected 435

-- 1b. Repoint the rows. company_id for the join, company for the card text (the board identity stays in source_id,
--     which is where the label belongs: every row keeps 'greenhouse:coupanginternal').
update jobs
   set company_id = '55bc16ac-b0eb-4246-b3b2-1ef6e5cae11d',
       company = 'Coupang'
 where company_id = '517e4888-e60d-458b-a9b6-a49ddfc8b9c8';

-- 1c. Verify nothing is left on the board row.
select count(*) as left_on_board_row from jobs where company_id = '517e4888-e60d-458b-a9b6-a49ddfc8b9c8';
-- expected 0

-- 1d. Remove the now-empty row. The NOT EXISTS makes it a no-op if 1c was not 0.
delete from companies
 where id = '517e4888-e60d-458b-a9b6-a49ddfc8b9c8'
   and not exists (select 1 from jobs where company_id = '517e4888-e60d-458b-a9b6-a49ddfc8b9c8');

-- 1e. Verify: employer row grew by the moved rows, and no row lost its company.
select (select count(*) from jobs where company_id = '55bc16ac-b0eb-4246-b3b2-1ef6e5cae11d' and is_active) as employer_active,
       (select count(*) from jobs where company_id is null and source_id = 'greenhouse:coupanginternal') as orphaned;


-- =====================================================================================================
-- MERGE 2 of 5: Home Chef (Internal Employees) (98) -> Home Chef
-- Config: greenhouse homechefinternalemployees, "Home Chef (Internal Employees)" -> "Home Chef" (slug "homechef")
-- =====================================================================================================

update jobs
   set company_id = '6d4afbd3-d584-4a31-a4ed-254665addc53',
       company = 'Home Chef'
 where company_id = '4f601edc-cd9b-48e7-a25e-6cc4fad30caa';

select count(*) as left_on_board_row from jobs where company_id = '4f601edc-cd9b-48e7-a25e-6cc4fad30caa';
-- expected 0

delete from companies
 where id = '4f601edc-cd9b-48e7-a25e-6cc4fad30caa'
   and not exists (select 1 from jobs where company_id = '4f601edc-cd9b-48e7-a25e-6cc4fad30caa');

select (select count(*) from jobs where company_id = '6d4afbd3-d584-4a31-a4ed-254665addc53' and is_active) as employer_active,
       (select count(*) from jobs where company_id is null and source_id = 'greenhouse:homechefinternalemployees') as orphaned;


-- =====================================================================================================
-- MERGE 3 of 5: SanMar-Internal (53) -> SanMar- External (34), then rename that row to "SanMar"
-- Config: greenhouse sanmaremployeeopenings "SanMar-Internal" -> "SanMar" (slug "sanmar" resolves to the row kept)
--         greenhouse sanmar "SanMar- External" -> "SanMar"
-- =====================================================================================================

update jobs
   set company_id = 'f3b7627c-b2c4-459d-957c-f6a78d0cb6b2',
       company = 'SanMar'
 where company_id = '9149df57-41c8-442e-8868-a26367faef83';

select count(*) as left_on_board_row from jobs where company_id = '9149df57-41c8-442e-8868-a26367faef83';
-- expected 0

delete from companies
 where id = '9149df57-41c8-442e-8868-a26367faef83'
   and not exists (select 1 from jobs where company_id = '9149df57-41c8-442e-8868-a26367faef83');

-- rename the surviving employer row
update companies set name = 'SanMar' where id = 'f3b7627c-b2c4-459d-957c-f6a78d0cb6b2';
update jobs set company = 'SanMar' where company_id = 'f3b7627c-b2c4-459d-957c-f6a78d0cb6b2';

select (select count(*) from jobs where company_id = 'f3b7627c-b2c4-459d-957c-f6a78d0cb6b2' and is_active) as employer_active,
       (select count(*) from jobs where company_id is null and source_id in ('greenhouse:sanmaremployeeopenings','greenhouse:sanmar')) as orphaned;


-- =====================================================================================================
-- MERGE 4 of 5: VEGA Americas Internal Applications (28) -> VEGA Americas (34)
-- Config: greenhouse vegaamericasinternalapplications "VEGA Americas Internal Applications" -> "VEGA Americas"
--         (slug "vegaamericas" resolves to the row kept)
-- NOTE: "Vega" (8b852036, 44 rows, no domain) is a different, unverified row. It is NOT merged here: nothing
-- establishes it is the same employer, and merging on a guess is how two companies become one wrong one.
-- =====================================================================================================

update jobs
   set company_id = '877372be-8dac-431e-bc22-20d8c0fc3ab9',
       company = 'VEGA Americas'
 where company_id = 'b6f4da33-25af-48e2-acb2-cca06f1ea7a4';

select count(*) as left_on_board_row from jobs where company_id = 'b6f4da33-25af-48e2-acb2-cca06f1ea7a4';
-- expected 0

delete from companies
 where id = 'b6f4da33-25af-48e2-acb2-cca06f1ea7a4'
   and not exists (select 1 from jobs where company_id = 'b6f4da33-25af-48e2-acb2-cca06f1ea7a4');

select (select count(*) from jobs where company_id = '877372be-8dac-431e-bc22-20d8c0fc3ab9' and is_active) as employer_active,
       (select count(*) from jobs where company_id is null and source_id = 'greenhouse:vegaamericasinternalapplications') as orphaned;


-- =====================================================================================================
-- MERGE 5 of 5: LILT (Production) (11) -> Lilt Corporate (23), then rename that row to "Lilt"
-- Config: ashby lilt-corporate "LILT (Production)" -> "Lilt Corporate"
-- THE SLUG FORCES THE DISPLAY NAME HERE. The employer row's slug is "lilt-corporate", and a config name of "Lilt"
-- would derive "lilt" and create a third row on the next fire. So the config keeps "Lilt Corporate" and the row is
-- renamed to "Lilt Corporate" too. If you want the card to read "Lilt", the durable way is to change the surviving
-- row's slug to "lilt" first (one statement, then the config name "Lilt"), not to rename the display alone.
-- =====================================================================================================

update jobs
   set company_id = '1ac4faa0-63f7-47ef-a596-d0666ca5fcac',
       company = 'Lilt Corporate'
 where company_id = '44ef1c2b-bb8c-4b23-b4d0-c6304ee14f39';

select count(*) as left_on_board_row from jobs where company_id = '44ef1c2b-bb8c-4b23-b4d0-c6304ee14f39';
-- expected 0

delete from companies
 where id = '44ef1c2b-bb8c-4b23-b4d0-c6304ee14f39'
   and not exists (select 1 from jobs where company_id = '44ef1c2b-bb8c-4b23-b4d0-c6304ee14f39');

update companies set name = 'Lilt Corporate' where id = '1ac4faa0-63f7-47ef-a596-d0666ca5fcac';

select (select count(*) from jobs where company_id = '1ac4faa0-63f7-47ef-a596-d0666ca5fcac' and is_active) as employer_active,
       (select count(*) from jobs where company_id is null and source_id in ('ashby:lilt-corporate','arbeitnow')) as orphaned_check_arbeitnow_is_broad;


-- =====================================================================================================
-- RENAMES, no merge: the row IS the employer and its name carries the board's audience.
-- Each pair: rename the company row, then the card text on its jobs. Config name changes so the next fire writes
-- the same name again (the adapter takes company from the config name).
-- =====================================================================================================

-- 6. Toshiba Global Commerce Solutions - External (95) -> "Toshiba Global Commerce Solutions"
--    Config: greenhouse toshibaglobalcommercesolutions
update companies set name = 'Toshiba Global Commerce Solutions' where id = '71f2046a-1cf2-4276-b840-061f6369e154';
update jobs set company = 'Toshiba Global Commerce Solutions' where company_id = '71f2046a-1cf2-4276-b840-061f6369e154';
select count(*) from jobs where company_id = '71f2046a-1cf2-4276-b840-061f6369e154' and is_active;  -- expected 95

-- 7. Arion Care- Internal Referrals | Arion Care Solutions (94) -> "Arion Care Solutions"
--    Config: greenhouse arion-care-referrals
update companies set name = 'Arion Care Solutions' where id = 'cb35078b-213b-4f1e-9eb0-edb2cd399149';
update jobs set company = 'Arion Care Solutions' where company_id = 'cb35078b-213b-4f1e-9eb0-edb2cd399149';
select count(*) from jobs where company_id = 'cb35078b-213b-4f1e-9eb0-edb2cd399149' and is_active;  -- expected 94

-- 8. PhyNet Dermatology LLC (External) (76) -> "PhyNet Dermatology"
--    Config: greenhouse phynetdermatology
update companies set name = 'PhyNet Dermatology' where id = '4da80a95-1c17-4db6-8648-2fbe62cc73df';
update jobs set company = 'PhyNet Dermatology' where company_id = '4da80a95-1c17-4db6-8648-2fbe62cc73df';
select count(*) from jobs where company_id = '4da80a95-1c17-4db6-8648-2fbe62cc73df' and is_active;  -- expected 76

-- 9. Backblaze External Website (33) -> "Backblaze"
--    Config: greenhouse backblaze
update companies set name = 'Backblaze' where id = '401b15dc-ecca-4945-acb8-6cda03a969b4';
update jobs set company = 'Backblaze' where company_id = '401b15dc-ecca-4945-acb8-6cda03a969b4';
select count(*) from jobs where company_id = '401b15dc-ecca-4945-acb8-6cda03a969b4' and is_active;  -- expected 33

-- 10. Bluestaq US External (15) -> "Bluestaq"
--     Config: greenhouse bluestaq. "Bluestaquk" (66eb7fba, 1 row, no domain) is left alone: a separate UK row is
--     a different question and this file does not guess.
update companies set name = 'Bluestaq' where id = 'fe6f289a-7444-420a-919c-ead30d5b6866';
update jobs set company = 'Bluestaq' where company_id = 'fe6f289a-7444-420a-919c-ead30d5b6866';
select count(*) from jobs where company_id = 'fe6f289a-7444-420a-919c-ead30d5b6866' and is_active;  -- expected 15

-- 11. Jumia Internal Mobility Board (13) -> "Jumia"
--     Config: greenhouse jumiainternalmobility
update companies set name = 'Jumia' where id = '1cce1bd7-23c1-413c-bdf6-1949182c5af6';
update jobs set company = 'Jumia' where company_id = '1cce1bd7-23c1-413c-bdf6-1949182c5af6';
select count(*) from jobs where company_id = '1cce1bd7-23c1-413c-bdf6-1949182c5af6' and is_active;  -- expected 13

-- 12. Enshored Inc. (External) (8) -> "Enshored"
--     Config: greenhouse enshored
update companies set name = 'Enshored' where id = '67cd46ba-e6e7-43b8-9fbb-a5d8b903a6a3';
update jobs set company = 'Enshored' where company_id = '67cd46ba-e6e7-43b8-9fbb-a5d8b903a6a3';
select count(*) from jobs where company_id = '67cd46ba-e6e7-43b8-9fbb-a5d8b903a6a3' and is_active;  -- expected 8


-- =====================================================================================================
-- NO EMPLOYER ROW, AND NOTHING TO MERGE - left as they are, deliberately.
-- =====================================================================================================
-- "Internal Board - for Logistics Hourly Paid Employees Only" 1758e1e1-257b-46c9-a7a5-bc1e625810c7, 22 rows,
-- no domain, slug "h2lp0ei2nf3oz4ydk7". The name identifies a board, not an employer, and nothing in the row says
-- which company it belongs to. The best available name is the one it has; inventing a merge would be the exact
-- failure this pass exists to fix. Needs the identity owner or the owner's own knowledge.
--
-- "Emp 1" 632da236-14a1-4a0c-b213-971357bbbdb1, 2 rows, no domain, from arbeitnow. A placeholder in the feed's
-- company field. Two rows do not justify a rule; if it is ever dropped, the place is the arbeitnow adapter next
-- to isSourceSelfCompany (scripts/adapters/arbeitnow.ts:103), not a SQL delete here.

-- =====================================================================================================
-- AFTER THE WHOLE FILE: one check that the shape is gone.
-- =====================================================================================================
select company, count(*) as rows
from jobs
where is_active and (company ~* '\m(internal|external)\M' or company ~* '\((production|staging|test|dev)\)' or company ~* '^emp [0-9]')
group by 1 order by 2 desc;
-- expected after: only "Internal Board - for Logistics Hourly Paid Employees Only" (22) and "Emp 1" (2).
