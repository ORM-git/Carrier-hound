-- 27 Dec 2026: job_expiry_candidates takes a cursor, so one run can read more than one page of 1,000.
--
-- Why. PostgREST returns at most 1,000 rows per response (API_MAX_ROWS_PER_RESPONSE in scripts/cleanup.ts), so a
-- single call with p_limit = 10,000 delivered 1,000 and the run had to treat that as the end of its read. The run
-- budget (MAX_EXPIRY_ROWS_PER_RUN) was therefore unreachable from the function path, and the only way to read more
-- was to raise p_limit, which changes nothing about the response cap.
--
-- The shape is a keyset cursor in two phases, because the ordering is `last_seen_at asc nulls first, id asc`:
--   phase 1 (p_nulls_done = false): the rows with no last_seen_at, walked by id alone. A row that has never been
--           seen is the deadest state a row can be in, so this block comes first and is usually tiny.
--   phase 2 (p_nulls_done = true): the dated rows, keyset on (last_seen_at, id).
-- coalesce(last_seen_at, '-infinity') would have made one phase possible and would also have stopped the
-- (last_seen_at, id) index from serving the predicate, which is the one thing this read cannot afford: the same
-- function is the reason the expiry read no longer pages by offset. So the split is in the caller's cursor, not in
-- the column.
--
-- Additive for callers: the three new arguments are defaulted, so an existing call that passes the original six by
-- name resolves to this definition unchanged. The six-argument overload is dropped so there is one function, not two
-- that can drift; PostgREST resolves RPC calls by named argument, and the only caller in this repo is
-- scripts/cleanup.ts.
--
-- Nothing else changes: same predicate, same return columns, same order, same limit clamp. A call with no cursor is
-- exactly the old read, which is what the deploy-order fallback in the caller relies on.
--
-- =============================================================================
-- ROLLBACK (commented, never executed):
--   This file replaces one function definition and touches no rows. The undo is 20261223d's definition:
--     create or replace function public.job_expiry_candidates(
--       p_now timestamptz, p_unseen_cutoff timestamptz, p_posted_cutoff timestamptz, p_usable_floor timestamptz,
--       p_skip_unseen boolean, p_limit integer) ...
--   followed by the same revoke/grant for that six-argument signature. The caller tolerates the old function: it
--   retries a rejected cursor call as a single call (see scripts/cleanup.ts), so the code can ship before this file.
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
    raise notice 'job_expiry_candidates not given a cursor: public.jobs has no source_id in this database';
    return;
  end if;

  execute $ddl$
    create or replace function public.job_expiry_candidates(
      p_now               timestamptz,
      p_unseen_cutoff     timestamptz,
      p_posted_cutoff     timestamptz,
      p_usable_floor      timestamptz,
      p_skip_unseen       boolean,
      p_limit             integer,
      p_nulls_done        boolean   default false,
      p_after_last_seen_at timestamptz default null,
      p_after_id          uuid      default null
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
         and (
               (not coalesce(p_nulls_done, false)
                 and j.last_seen_at is null
                 and (p_after_id is null or j.id > p_after_id))
            or (coalesce(p_nulls_done, false)
                 and j.last_seen_at is not null
                 and (p_after_last_seen_at is null
                      or j.last_seen_at > p_after_last_seen_at
                      or (j.last_seen_at = p_after_last_seen_at
                          and j.id > coalesce(p_after_id, '00000000-0000-0000-0000-000000000000'::uuid))))
             )
       order by j.last_seen_at asc nulls first, j.id asc
       limit greatest(coalesce(p_limit, 10000), 0);
    $body$;
  $ddl$;

  -- One function, not two: the six-argument definition would otherwise still answer a call that passes six names, and
  -- two definitions of one read are how the order drifted apart last time.
  execute 'drop function if exists public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer)';

  execute 'revoke execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer, boolean, timestamptz, uuid) from public';
  execute 'revoke execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer, boolean, timestamptz, uuid) from anon, authenticated';
  execute 'grant execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer, boolean, timestamptz, uuid) to service_role';
end
$guard$;
