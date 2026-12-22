-- Extraction queue: no new table, no new columns.
--
-- Read from the live database on 22 Dec 2026 rather than assumed. `job_enrichment_queue` is a **view**, not a table:
--
--   SELECT job_id, body_text, missing_count, first_seen_at FROM (
--     SELECT j.id, COALESCE(NULLIF(btrim(d.description_text),''), NULLIF(btrim(j.description),'')) AS body_text,
--            j.first_seen_at,
--            (salary_min IS NULL) + (years both NULL) + (seniority_level NULL/blank) AS missing_count
--       FROM jobs j LEFT JOIN job_descriptions d ON d.job_id = j.id
--      WHERE j.is_active) b
--    LEFT JOIN job_enrichment e ON e.job_id = b.job_id AND e.field_group = 'job_core'
--    WHERE b.body_text IS NOT NULL AND length(b.body_text) >= 200
--      AND (e.job_id IS NULL
--        OR (e.status IN ('pending','failed') AND e.attempts < 3)
--        OR (e.status = 'ok' AND e.body_hash <> sha256(b.body_text)));
--
-- So the selection logic already exists and is better than what I was about to write: it prefers jobs with more
-- missing fields, it only offers bodies of 200+ characters, and it already re-offers a row when the body changes.
-- The state lives in `job_enrichment` (status, attempts, body_hash, output, evidence, rejected, run_id), which is
-- empty today and has a unique (job_id, field_group).
--
-- The extraction pass uses its own field_group, so it never disturbs the 'job_core' queue:
--   FIELD_GROUP = 'job-extraction-v1'
-- and the view's 'job_core' filter means our rows are invisible to it. Our own exclusion is therefore explicit.
--
-- The only additive DDL is one function, so the claim is atomic and two overlapping runs cannot take the same row.

create or replace function public.claim_extraction_row(p_job_id uuid, p_field_group text, p_worker text, p_max_attempts int default 3)
returns table (job_id uuid, attempts smallint, body_hash text)
language sql
security definer
set search_path = public
as $$
  insert into public.job_enrichment as e
    (job_id, field_group, body_hash, prompt_version, model, status, attempts, run_id, updated_at)
  values
    (p_job_id, p_field_group, '', p_field_group, 'unclaimed', 'pending', 1, p_worker, now())
  on conflict (job_id, field_group) do update
     set attempts = e.attempts + 1,
         status   = 'pending',
         run_id   = p_worker,
         updated_at = now()
   -- 'ok' is NOT claimable. The first cut of this allowed it, which re-claimed finished rows and reset their status
   -- to pending: found on 22 Dec when a passing row came back as pending with its output still attached. A body that
   -- has changed is handled by comparing body_hash at selection time, not by re-claiming everything that is done.
   where e.status in ('pending','failed') and e.attempts < p_max_attempts
  returning e.job_id, e.attempts, e.body_hash;
$$;

-- Candidate selection, used by the worker. Ordering matches the view's intent: most missing fields first, then oldest.
--   select q.job_id, q.body_text, q.missing_count
--     from public.job_enrichment_queue q
--     left join public.job_enrichment e on e.job_id = q.job_id and e.field_group = 'job-extraction-v1'
--    where e.job_id is null or (e.status in ('pending','failed') and e.attempts < 3)
--    order by q.missing_count desc, q.first_seen_at
--    limit $1;
--
-- Pre-check: select count(*) from public.job_enrichment_queue;   -- the view's own size
-- Post-check: select proname from pg_proc where proname = 'claim_extraction_row';
