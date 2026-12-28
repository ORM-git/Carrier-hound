-- 20261228b_job_expiry_candidates_cursor.sql
--
-- The expiry candidate read can page, so a run's budget stops being the API's response cap.
--
-- What was wrong, measured 28 Dec 2026 in the repo (scripts/cleanup.ts):
--
--   The caller asks job_expiry_candidates for 10,000 rows (MAX_EXPIRY_ROWS_PER_RUN). PostgREST returns at most
--   1,000 per response (API_MAX_ROWS_PER_RESPONSE), and the function took a limit but no cursor, so the caller
--   computed its ceiling as min(10,000, 1,000) = 1,000 and reported itself truncated on every run that filled it.
--   The fallback PostgREST query path already pages with a keyset cursor on (last_seen_at, id)
--   (readExpiryCandidates / expiryCursorFilter), so the preferred read had a tenth of the throughput of the path it
--   replaced. That is a ceiling on how many rows one run can act on, not a slow query: with a candidate set in the
--   hundreds of thousands, a run that can only reach the first 1,000 falls behind at a fixed rate no index changes.
--
-- The cursor is the order the read already used. 20261223d established last_seen_at asc nulls first, id asc, so nothing
-- about the predicate, the rules or the order changes here. What changes is that the walk has TWO PHASES, because a
-- single nullable cursor cannot express the move from the never-seen rows to the dated ones:
--
--   phase 1 (p_nulls_done = false)  rows with last_seen_at IS NULL, in id order, continuing on p_after_id.
--   phase 2 (p_nulls_done = true)   rows with last_seen_at IS NOT NULL, in (last_seen_at, id) order, starting with no
--                                   dated cursor and continuing on the row comparison.
--
-- The defect this shape fixes, found by the job-write lane running both migrations rather than reading them: with one
-- nullable cursor, a walk whose never-seen head is longer than a page pages to the end of that head, gets a SHORT page,
-- reads it as the end of the set, and reports reachedEnd true - the dated rows are never read, and nothing says so. It
-- fires as soon as the null head reaches the page size, which on this corpus is not an edge case. The explicit phase
-- flag is what tells the function to restart at the dated rows instead of stopping.
--
-- p_now stays the clock for every page. The shield's 7-day window is computed from p_now, which the caller passes
-- once per run, so every page of one run judges a board against the same instant and a page boundary cannot change
-- which rows are shielded. It must not become now(): two pages of one run would then disagree, and the dry run would
-- stop describing the set the live run reads.
--
-- The 6-argument signature stays as a wrapper for one deploy cycle, because the cleanup cron calls it and a migration
-- applies before the script deploy lands. It delegates with no cursor, i.e. exactly today's behaviour: the first
-- page, capped by its own limit. Drop it in a later migration once the caller is on the 8-argument shape.
--
-- Cost: one extra index-ordered walk per page, at most 10 pages per run at today's budget. The candidate read is
-- ordered by (last_seen_at, id) and there is no index on that column in production; the ordered walk is the shape an
-- index on (last_seen_at asc nulls first, id) would make cheap, and that is a separate card. Paging does not depend
-- on it: it bounds the work per statement either way.
--
-- =============================================================================
-- ROLLBACK (commented, never executed):
--   This file replaces one function definition and adds one signature. Nothing is backfilled and no row changes.
--   1. Re-apply 20261223d_job_expiry_candidates_order_by_last_seen.sql, which restores the 6-argument body and its
--      grants.
--   2. drop function if exists public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer, timestamptz, uuid);
--   The caller must be deployed at or before the 6-argument shape before step 2, or the paged read answers 42883 and
--   cleanup refuses to expire anything for that pass (loudly, by design).
-- =============================================================================

create or replace function public.job_expiry_candidates(
  p_now                timestamptz,
  p_unseen_cutoff      timestamptz,
  p_posted_cutoff      timestamptz,
  p_usable_floor       timestamptz,
  p_skip_unseen        boolean,
  p_limit              integer,
  p_after_last_seen_at timestamptz,
  p_after_id           uuid,
  p_nulls_done         boolean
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
as $function$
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
     and (
           -- Phase 1, the never-seen rows. They sort before every dated row, so this phase continues on id alone and
           -- ends when a page comes back short or empty. p_after_id null means the phase has not started.
           (not coalesce(p_nulls_done, false)
            and j.last_seen_at is null
            and (p_after_id is null or j.id > p_after_id))
           -- Phase 2, the dated rows. The caller sets p_nulls_done when a null-phase page came back short or empty, and
           -- starts this phase with no dated cursor; p_after_last_seen_at null means "from the beginning of the phase".
        or (coalesce(p_nulls_done, false)
            and j.last_seen_at is not null
            and (p_after_last_seen_at is null
                 or (j.last_seen_at, j.id) > (p_after_last_seen_at, p_after_id)))
         )
   order by j.last_seen_at asc nulls first, j.id asc
   limit greatest(coalesce(p_limit, 10000), 0);
$function$;

-- The 6-argument signature, unchanged in meaning: one page, no cursor. Kept for the deploy window.
create or replace function public.job_expiry_candidates(
  p_now           timestamptz,
  p_unseen_cutoff timestamptz,
  p_posted_cutoff timestamptz,
  p_usable_floor  timestamptz,
  p_skip_unseen   boolean,
  p_limit         integer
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
as $function$
  select *
    from public.job_expiry_candidates(
           p_now, p_unseen_cutoff, p_posted_cutoff, p_usable_floor, p_skip_unseen, p_limit,
           null::timestamptz, null::uuid, false
         );
$function$;

-- Grants attach to a signature, so both get them. Without the 8-argument line the new function is executable by anon
-- and authenticated, which is the hole 20261223a's guard block closed for the 6-argument one.
revoke execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer, timestamptz, uuid, boolean) from public;
revoke execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer, timestamptz, uuid, boolean) from anon, authenticated;
grant  execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer, timestamptz, uuid, boolean) to service_role;

revoke execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) from public;
revoke execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) from anon, authenticated;
grant  execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) to service_role;
