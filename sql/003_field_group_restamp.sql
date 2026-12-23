-- The extraction pass wrote its rows under field_group 'job-job-extraction-v1'. Restamp them to 'job-extraction-v1'.
--
-- Cause: the worker built the group as `job-${EXTRACTION_CONTRACT_VERSION}`, and the contract name already reads
-- 'job-extraction-v1'. The double prefix has no reader: the queue view joins on 'job_core', the migration's own
-- post-check and every comment ask for 'job-extraction-v1', and nothing anywhere asks for the doubled form. The writer
-- was the bug, and it is fixed in scripts/enrich-worker.ts (FIELD_GROUP = EXTRACTION_CONTRACT_VERSION).
--
-- Measured on the live database, 23 Dec 2026: 51 rows under 'job-job-extraction-v1' (all from runs on 22-23 Dec),
-- 44 under the correct group (the 22 Dec bench). Without this, the rows those runs wrote are invisible to anything that
-- reads the contract group - including the coverage count, which is how the mismatch was found.
--
-- Pre-check:
--   select field_group, count(*), max(updated_at)
--     from public.job_enrichment group by 1 order by 2 desc;
--   -- conflicts: a job that somehow has a row in BOTH groups. Expected 0; the update below skips any it finds.
--   select count(*) from public.job_enrichment a
--     join public.job_enrichment b on a.job_id = b.job_id
--    where a.field_group = 'job-job-extraction-v1' and b.field_group = 'job-extraction-v1';
--
-- Post-check:
--   select field_group, count(*) from public.job_enrichment group by 1 order by 2 desc;
--   -- the doubled group must be absent, and 'job-extraction-v1' must have grown by the number the pre-check counted.

update public.job_enrichment e
   set field_group = 'job-extraction-v1',
       updated_at = now()
 where e.field_group = 'job-job-extraction-v1'
   and not exists (
     select 1 from public.job_enrichment x
      where x.job_id = e.job_id and x.field_group = 'job-extraction-v1'
   );
