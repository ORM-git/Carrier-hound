-- ============================================================================
-- Migration: 20270102a_job_function_stamp_control_as_live.sql
-- STATUS: NOT APPLIED - apply manually in the Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20270102a_job_function_stamp_control_as_live
--
-- Writes down the switch production already has for the job-function stamp (row 373). On production it is meant to change
-- nothing.
--
-- WHY. 20261224a creates job_function_stamp_control switched off with no source in its list, and the switch was then
-- turned on by hand for 43 source types (read from production at 06:47Z on 2 Jan 2027). No file in this folder says so. A
-- database rebuilt from here would come up with the stamp off, and every new job from any of those sources would arrive
-- with no category.
--
-- IT ONLY REPLACES THE SEEDED ROW. The row is changed only while it still is what 20261224a put there: off, with an empty
-- list. A switch that anyone has set since, in production or elsewhere, is left alone. So is one that was turned off on
-- purpose, because that keeps its list of sources.
--
-- READ THIS FIRST. In production it should return true and 43 source types, listed below in the SET in the order
-- production carries them, and the statement below then has nothing to do. Where it returns anything else, correct this
-- file before running it. On a rebuilt database it returns false and an empty list, which is the case this file is for.
--   SELECT enabled, source_types FROM public.job_function_stamp_control WHERE id;
--
-- ROLLBACK
-- NOTE: none is needed where nothing changed. Elsewhere, put the seeded row back by hand:
--   UPDATE public.job_function_stamp_control SET enabled = false, source_types = ARRAY[]::text[], updated_at = now() WHERE id;
-- ============================================================================

UPDATE public.job_function_stamp_control
   SET enabled = true, source_types = ARRAY['amazon_jobs', 'arbeitnow', 'ashby', 'bamboohr', 'breezy', 'careerplug', 'careerspage', 'comeet', 'eightfold', 'embeddedjson', 'gem', 'greenhouse', 'greenhouse-board', 'htmllist', 'icims', 'indeed', 'jazzhr', 'jsonapi', 'jsonld', 'keka', 'kula', 'lever', 'linkedin', 'manatal', 'microsoft_careers', 'naukri', 'oracle', 'paylocity', 'personio', 'pinpoint', 'recruitee', 'remoteok', 'remotive', 'rippling', 'smartrecruiters', 'softgarden', 'successfactors', 'teamtailor', 'weworkremotely', 'workable', 'workday', 'wpjobs', 'zoho_recruit']::text[], updated_at = now()
 WHERE id AND enabled IS FALSE AND source_types = ARRAY[]::text[];
