-- 27 Dec 2026: dedupe_jobs_by_role ranks by source_priority before arrival time.
--
-- Latent defect, no behavioural change today: NOTHING CALLS THIS FUNCTION. There is no cron entry, no route and no
-- script reference in the repo beyond its own definition and a revoke, and pg_cron has no job naming it. It is a
-- manual maintenance command, documented as one. That is exactly why it needs fixing: the next person to run it by
-- hand, following its header, would expire rows across the whole active table in a single statement with no audit
-- trail.
--
-- What was wrong. The ranking was
--     coalesce(verified, false) DESC, first_seen_at ASC NULLS LAST, id
-- so within a role key the OLDEST row won. An aggregator that polls continuously reaches a posting before the
-- employer's own ATS, which is crawled on a rotation, so the rule systematically keeps the scrape and expires the
-- canonical row - and the purge then deletes the canonical row. Measured on 27 Dec 2026: 985 jobspy rows were
-- retired by the merge path (which ranks correctly, by source_priority) and then purged; had the role dedupe been
-- the writer, the same 985 would have retired the ATS rows instead.
--
-- What changes. source_priority moves ahead of first_seen_at in BOTH branches, so the order becomes
--     coalesce(verified, false) DESC, coalesce(source_priority, 2) ASC, first_seen_at ASC NULLS LAST, id
-- source_priority is 1 for ats/direct/greenhouse/lever/ashby/smartrecruiters/workday/amazon/microsoft and 2
-- otherwise, as merge_job_by_dedupe_priority computes it. Rows with no source_priority coalesce to 2, so they rank
-- behind every priority-1 row and ahead of nothing - the same place an unknown source belongs.
--
-- Nothing else changes: same signature, same return columns, same partition key, same predicate, same two branches,
-- same SECURITY DEFINER and search_path.
--
-- ROLLBACK (commented, never executed): re-apply this file's CREATE OR REPLACE with both ORDER BY clauses changed
-- back to
--     coalesce(j.verified, false) DESC, j.first_seen_at ASC NULLS LAST, j.id
-- No rows are touched, so there is nothing to backfill or restore.

create or replace function public.dedupe_jobs_by_role(p_apply boolean default false)
returns table(role_key text, kept_id uuid, duplicate_id uuid, applied boolean)
language plpgsql
security definer
set search_path to 'public'
as $function$
BEGIN
  IF p_apply IS TRUE THEN
    RETURN QUERY
    WITH ranked AS (
      SELECT j.id,
             public.jobs_role_key(j.company, j.title, j.location) AS rk,
             row_number() OVER (
               PARTITION BY public.jobs_role_key(j.company, j.title, j.location)
               ORDER BY coalesce(j.verified, false) DESC, coalesce(j.source_priority, 2) ASC, j.first_seen_at ASC NULLS LAST, j.id
             ) AS rn
      FROM public.jobs j
      WHERE j.is_active IS TRUE
    ),
    keepers AS (SELECT r.rk, r.id FROM ranked r WHERE r.rn = 1),
    upd AS (
      UPDATE public.jobs jb
         SET is_active = false, status = 'expired'
        FROM ranked r
       WHERE jb.id = r.id AND r.rn > 1
      RETURNING jb.id AS dup_id, r.rk AS dup_rk
    )
    SELECT upd.dup_rk, k.id, upd.dup_id, true
      FROM upd JOIN keepers k ON k.rk = upd.dup_rk;
  ELSE
    RETURN QUERY
    WITH ranked AS (
      SELECT j.id,
             public.jobs_role_key(j.company, j.title, j.location) AS rk,
             row_number() OVER (
               PARTITION BY public.jobs_role_key(j.company, j.title, j.location)
               ORDER BY coalesce(j.verified, false) DESC, coalesce(j.source_priority, 2) ASC, j.first_seen_at ASC NULLS LAST, j.id
             ) AS rn
      FROM public.jobs j
      WHERE j.is_active IS TRUE
    )
    SELECT d.rk, k.id, d.id, false
      FROM ranked d JOIN ranked k ON k.rk = d.rk AND k.rn = 1
     WHERE d.rn > 1;
  END IF;
END;
$function$;
