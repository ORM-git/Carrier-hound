-- job_expiry_candidates: the window count stops forcing a full sort (23 Dec 2026)
--
-- Why: the first real cleanup dry run (run 51152484912, 22 Dec 19:44Z) failed with
--   "job_expiry_candidates failed: canceling statement due to statement timeout"
-- and read 0 candidates. The plan explains it: the candidate set is large (534,505 rows on 22 Dec), and
-- `count(*) over ()` makes Postgres materialise and fully sort every matching row before the LIMIT can apply -
-- EXPLAIN showed `Sort 557212 rows` above a `Seq Scan on jobs` of 575,745 rows. With a window function the
-- LIMIT 10000 cannot become a bounded top-N sort, so the whole set is sorted to produce a number.
--
-- The rewrite keeps the same signature, the same predicate, the same ordering and the same limit, and returns
-- the same columns. It only moves the window count out of the row stream: the rows are ordered and limited
-- first, and total_count is a scalar subquery over the same candidate CTE, so it is still the whole filtered
-- set rather than the page, and still computed from the same call and the same snapshot as the rows.
--
-- Measured before and after, read-only, on production, 23 Dec 2026:
--   before (window count):      statement timeout (>2 min), 0 rows returned
--   after  (this definition):   16.5 s, 10,000 rows returned, total_count 534,505
-- The remaining cost is the count itself (~12.9 s of the 16.5 s, a sequential scan over the active rows). That
-- is the next target, and it is not addressed here: making it index-only needs its own measurement.
--
-- Everything else about the function is unchanged: STABLE, SECURITY DEFINER, search_path pinned, EXECUTE
-- revoked from PUBLIC/anon/authenticated and granted to service_role only. Replacing a function does not change
-- its privileges, and they are restated below so the file is self-contained and re-runnable.
--
-- =============================================================================
-- ROLLBACK (commented, never executed): re-apply the previous definition, which is the body in
-- docs/proposed/20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql (the `count(*) over ()` version).
-- No data is touched by either definition; this is a function body only.
-- =============================================================================

create or replace function public.job_expiry_candidates(
  p_now            timestamptz,
  p_unseen_cutoff  timestamptz,
  p_posted_cutoff  timestamptz,
  p_usable_floor   timestamptz,
  p_skip_unseen    boolean,
  p_limit          integer
)
returns table (
  id           uuid,
  title        text,
  company      text,
  source       text,
  source_id    text,
  source_type  text,
  last_seen_at timestamptz,
  posted_at    timestamptz,
  expires_at   timestamptz,
  total_count  bigint
)
language sql
stable
security definer
set search_path = public
as $$
  with cand as (
    select j.id, j.title, j.company, j.source, j.source_id, j.source_type,
           j.last_seen_at, j.posted_at, j.expires_at
      from public.jobs j
     where j.is_active = true
       and (
             j.expires_at < p_now
          or (not coalesce(p_skip_unseen, false) and j.last_seen_at < p_unseen_cutoff)
          or (j.posted_at < p_posted_cutoff and j.posted_at >= p_usable_floor)
           )
       and not exists (
             select 1
               from public.job_board_seen b
              where b.source_id = j.source_id
                and b.seen_at >= p_now - interval '7 days'
           )
  )
  select c.id, c.title, c.company, c.source, c.source_id, c.source_type,
         c.last_seen_at, c.posted_at, c.expires_at,
         (select count(*) from cand) as total_count
    from cand c
   order by c.posted_at asc nulls last, c.id asc
   limit greatest(coalesce(p_limit, 10000), 0);
$$;

revoke execute on function public.job_expiry_candidates(timestamptz,timestamptz,timestamptz,timestamptz,boolean,integer) from public, anon, authenticated;
grant execute on function public.job_expiry_candidates(timestamptz,timestamptz,timestamptz,timestamptz,boolean,integer) to service_role;
