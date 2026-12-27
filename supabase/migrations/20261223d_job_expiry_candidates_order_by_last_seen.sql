-- 23 Dec 2026: the expiry read is ordered by last_seen_at, not by posted_at.
--
-- What the order decides. A cleanup run reads at most MAX_EXPIRY_ROWS_PER_RUN candidates, so the order is not a
-- display preference: it decides which rows the run reaches at all. Ordered by posted_at, the head is the oldest
-- postings, and those are exactly the rows the open-board guard preserves, because a board that has listed a job for
-- years returns it on every crawl. Measured on 23 Dec 2026 (mode: full-run predicate, skip_unseen = false):
-- 1,000 candidates read, 61 expired. The candidate set was 439,839 rows, of which 94,288 were genuinely stale
-- (last_seen_at outside the 7-day window) and none of them was reachable, because they sit behind a head that never
-- clears: the head only advances by the rows that expire.
--
-- Ordered by last_seen_at ascending, nulls first, the head is the least-recently-seen rows, and those are the rows the
-- guards do not preserve. The guard preserves by definition a row seen inside the window, so a bounded read now spends
-- its budget where rows can leave the set.
--
-- Nothing else about the function changes: same signature, same return columns, same predicate, same limit. The
-- caller (scripts/cleanup.ts) orders its own fallback query the same way, so the dry run and the live run still read
-- one set in one order, and both paths keep the same bound.
--
-- Nulls first: a row with no last_seen_at has never been seen, which is the deadest state a row can be in, and it
-- belongs at the head rather than behind every dated row.

--
-- =============================================================================
-- ROLLBACK (commented, never executed):
--   This file replaces one function definition and touches no rows, so there is nothing to backfill or restore: the
--   undo is the previous definition, and it lives in 20261223a_job_board_seen_and_expiry_candidates.sql.
--   Either re-apply that file's function body, or run this file's CREATE OR REPLACE with the ORDER BY changed back to
--     order by j.posted_at asc nulls last, j.id asc
--   followed by the same revoke and grant the guard block below already runs:
--     revoke execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) from public, anon, authenticated;
--     grant  execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) to service_role;
--   A DROP is not the undo: cleanup calls this function, so dropping it moves the read to the fallback query path
--   rather than back to the previous order. To stop the new order without touching the database at all, the caller
--   side of this change is in scripts/cleanup.ts, whose expirySelect carries the same order.
-- =============================================================================

do $guard$
begin
  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'jobs'
       and column_name = 'source_id'
  ) then
    raise notice 'job_expiry_candidates not reordered: public.jobs has no source_id in this database';
    return;
  end if;

  execute $ddl$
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
      expires_at   timestamptz
    )
    language sql
    stable
    security definer
    set search_path = public
    as $body$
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
       order by j.last_seen_at asc nulls first, j.id asc
       limit greatest(coalesce(p_limit, 10000), 0);
    $body$;
  $ddl$;

  execute 'revoke execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) from public';
  execute 'revoke execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) from anon, authenticated';
  execute 'grant execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) to service_role';
end
$guard$;
