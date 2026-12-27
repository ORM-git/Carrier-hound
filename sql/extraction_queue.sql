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


-- Function grants, the rule for every function a migration creates.
--
--   revoke execute on function public.<fn>(<args>) from public, anon, authenticated;
--   grant  execute on function public.<fn>(<args>) to service_role;
--
-- In the same statement that creates the function, not later. PostgREST exposes every function in the public schema that
-- the requesting role can execute, so a helper written for a worker is a public endpoint the moment it exists: anon
-- needs no login and no key beyond the publishable one. Two functions created on 22 Dec 2026 shipped with the default
-- grant and were only caught the same afternoon - claim_extraction_row, which lets a caller increment attempts on any
-- job, and candidate_extraction_rows, which returns job ids and body text.
--
-- Only relax this for a function the site itself calls from the browser, and say why in a comment above it.
--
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

revoke execute on function public.claim_extraction_row(uuid, text, text, int) from public, anon, authenticated;
grant  execute on function public.claim_extraction_row(uuid, text, text, int) to service_role;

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

-- Handing an attempt back.
--
-- The claim increments attempts, which is right for a row's own failure and wrong for the provider's. A quota outage
-- or a 5xx for ten minutes would otherwise walk every row it touched up its attempt ceiling (3), after which the claim
-- function will not offer the row again and a perfectly good row is gone. Measured 22 Dec: the free tier is 100
-- requests per DAY per model, so an exhausted key is a normal daily event, not an exception.
--
-- So a provider refusal releases the attempt it took. Contract rejections do not: those are the row's own fault and
-- stay counted against it.
create or replace function public.release_extraction_attempt(
  p_job_id uuid, p_field_group text, p_error text default null
) returns void
language sql
security definer
set search_path = public
as $$
  update public.job_enrichment
     set attempts = greatest(attempts - 1, 0),
         status = 'pending',
         last_error = p_error,
         updated_at = now()
   where job_id = p_job_id
     and field_group = p_field_group
     and status <> 'ok';
$$;

revoke execute on function public.release_extraction_attempt(uuid, text, text) from public, anon, authenticated;
grant  execute on function public.release_extraction_attempt(uuid, text, text) to service_role;

-- Pre-check:  select proname from pg_proc where proname = 'release_extraction_attempt';
-- Post-check: select job_id, attempts, status from public.job_enrichment where field_group = 'job-extraction-v1' limit 5;

-- Measured on the live database, 22 Dec 2026, EXPLAIN (ANALYZE, BUFFERS) on the candidate query the worker issues:
--
--   Limit (actual time=13824.708..14035.285 rows=100)
--     -> Nested Loop Left Join (actual time=13824.706..14035.221 rows=100)
--          -> Parallel Seq Scan on jobs j (actual time=0.685..12883.334 rows=381637 loops=2)
--          -> Sort Method: external merge  Disk: 17888kB / 16944kB
--   Buffers: shared hit=1878 read=253400, temp read=1666 written=4362
--
-- 14.0 seconds, a sequential scan of 763k active rows, and a disk sort on a computed expression (missing_count) that
-- no index can serve. It is tolerable while this is the only thing asking, and it is not worth optimising: the
-- served-jobs design replaces this query with an indexed read on job_served (see sql/002_served_jobs.sql).
--
-- Interim, recorded rather than implemented: ordering by first_seen_at and capping the scan removes the disk sort, not
-- the scan. What was implemented instead is the thing that matters more: a claim that fails or times out reports
-- outcome 'claim_unavailable' with its elapsed time and exit code 3, so the run log can never confuse it with an empty
-- queue.
--
-- Run ids carry their origin: the worker writes 'worker-<id>', the bench lane writes 'bench-<id>'. Counting rows by
-- field group alone is not safe - the bench's first batch wrote 'job-job-extraction', and its rows are separable today
-- only by model and run_id. A `purpose` column is in the owner's 27 Dec SQL batch.

-- The queue's identity is the contract version, not a hardcoded string.
--
-- job_enrichment_queue joins job_enrichment on field_group = 'job_core' (read from pg_get_viewdef on 22 Dec). This pass
-- writes field_group = 'job-extraction-v1', so for every row it owns the join finds nothing: finished and exhausted rows
-- stay eligible in the view forever, claim_extraction_row refuses them, and a run can spend its whole candidate window
-- claiming zero and reporting "claimed 0" - which reads exactly like an empty queue.
--
-- Decided deliberately: the contract version IS the identity of a pass. A new contract version legitimately re-extracts
-- the corpus, so the queue must be per version. The view keeps its 'job_core' filter because that is what it was built
-- for, and a check on 22 Dec found no other reader of it in the repository (GitHub code search: enrich-worker.ts and this
-- file only) and no dependent view in the database, so nothing else is relying on the mismatch being harmless.
--
-- This function is the worker's candidate contract: same join, same ordering, same eligibility rule, with the field
-- group as a parameter.
create or replace function public.candidate_extraction_rows(p_field_group text, p_limit int default 100)
returns table (job_id uuid, body_text text, missing_count integer, first_seen_at timestamptz)
language sql
stable
-- PARALLEL SAFE is not decoration. Without it a function disables parallel query inside itself, and the planner fell
-- back to a serial merge join over 766k rows: the first version of this function took over 100 seconds for five rows
-- and would have hit the worker's claim timeout. With it, the plan is a parallel seq scan with a gather merge and the
-- call returns in 12.7 s against the view's 14.0 s. Measured on the live database, 22 Dec 2026.
parallel safe
as $$
  select b.job_id, b.body_text, b.missing_count, b.first_seen_at
  from (
    select j.id as job_id,
           coalesce(nullif(btrim(d.description_text), ''), nullif(btrim(j.description), '')) as body_text,
           j.first_seen_at,
           (j.salary_min is null)::integer
             + (j.experience_years_min is null and j.experience_years_max is null)::integer
             + (j.seniority_level is null or btrim(j.seniority_level) = '')::integer as missing_count
    from jobs j
    left join job_descriptions d on d.job_id = j.id
    where j.is_active
  ) b
  left join job_enrichment e on e.job_id = b.job_id and e.field_group = p_field_group
  where b.body_text is not null and length(b.body_text) >= 200
    and (e.job_id is null
      or (e.status in ('pending', 'failed') and e.attempts < 3)
      or (e.status = 'ok' and e.body_hash <> encode(digest(b.body_text, 'sha256'), 'hex')))
  order by b.missing_count desc, b.first_seen_at
  limit greatest(p_limit, 0);
$$;

revoke execute on function public.candidate_extraction_rows(text, int) from public, anon, authenticated;
grant  execute on function public.candidate_extraction_rows(text, int) to service_role;

comment on function public.candidate_extraction_rows(text, int) is
  'Eligible rows for one enrichment pass, identified by its field group. Replaces reading job_enrichment_queue, whose eligibility join is hardcoded to job_core.';

-- Pre-check:  select proname from pg_proc where proname = 'candidate_extraction_rows';
-- Post-check: select count(*) from public.candidate_extraction_rows('job-extraction-v1', 100);
