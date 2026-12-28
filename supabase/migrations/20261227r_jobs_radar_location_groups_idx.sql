-- ============================================================================
-- Migration: 20261227r_jobs_radar_location_groups_idx.sql
-- STATUS: APPLIED 2026-12-27T08:52:00Z - valid, ready, non-unique, four key columns in order
--   (location, country_code, remote_scope, remote_eligibility), INCLUDE (verified), 47 MB.
-- Checksum history: the pre-correction bytes hashed e7adb6f35e93ac6861c4e3bc96e9d24d6c8f08fa069553f2990e5c406908d444
--   and said "NOT APPLIED". That header was wrong - the index was live in production from 08:52:00Z - and the
--   ledger checksum is taken from these corrected bytes, not from that one.
-- Letter assigned by the keeper 27 Dec 2026 (ledger), after 20261227f and 20261227h were found taken.
-- Applied manually, one statement at a time, outside a transaction block. Recording is still owed:
-- once this file is committed to main, run
--   node scripts/record-migration.cjs 20261227r_jobs_radar_location_groups_idx
--
-- MUST BE EXECUTED OUTSIDE A TRANSACTION BLOCK (do NOT wrap in BEGIN / COMMIT).
-- CREATE INDEX CONCURRENTLY cannot run inside one; the server rejects it outright.
--
-- Purpose:
--   public.radar_location_groups() is killed by a 120-second statement timeout. The job logs carry
--   `code=57014 message=canceling statement due to statement timeout` about 122 and 127 seconds after
--   the RPC starts, and every rebuild for three days has fallen back to the paged walk
--   (`read path=pages ... reason=rpc-error`). EXPLAIN (FORMAT JSON) on the function's body shows why:
--
--     Aggregate Hashed Finalize  rows 88,767  width 86
--       Gather                   Workers Planned 1
--         Aggregate Hashed Partial
--           Index Scan jobs_active_match_covering_idx  rows 357,668  width 71
--             Filter: ((source_type IS NULL) OR (source_type <> 'jobspy'::text))
--
--   It is an Index Scan and not an Index Only Scan because jobs_active_match_covering_idx carries
--   location, country_code, remote_scope, source_type and verified but NOT remote_eligibility. Every one
--   of the 357,668 matching rows gets a heap fetch, and under ingest IO that is the whole minute.
--
--   This index carries exactly the four group keys plus verified, under exactly the function's predicate,
--   so the plan becomes an Index Only Scan with no heap access at all. It is deliberately narrow: the
--   258 MB covering index created this morning by 20261227a is not touched, because replacing it to widen
--   one INCLUDE column costs a rebuild window and this costs 25-30 MB beside it.
--
--   Expected size: 357,668 entries x roughly 75 bytes = about 27 MB (arithmetic from the plan's row
--   estimate and column widths, not a measurement). Write cost: one more index to maintain on every job
--   update, on a table that already carries 49.
--
-- Why this index and not #3788's widened covering index (20261227a_jobs_active_match_covering_remote_eligibility):
--   #3788 appends remote_eligibility to the INCLUDE list of a new covering index over the same predicate -
--   247 MB today plus roughly 15 MB for the added column, about 262 MB - and then drops the old one. It is the
--   correct shape for the jobs listing, which is ordered by (verified DESC, posted_at DESC), and it would make
--   this aggregate index-only. But it is index-only over 262 MB: every one of the 357,668 matching entries has to
--   be read, because source_type is a filter and not an index condition. This index reads four short group keys
--   and one boolean - 357,668 entries, about 27 MB - so it is roughly a tenth of the IO for the same answer.
--   The whole finding is that this query dies under IO contention, and 262 MB is ten times closer to the ceiling
--   at exactly the moment contention is worst. #3788 is NOT applied and is not to be applied while this exists:
--   its own verification step 2 ("confirm the plan reads Index Only Scan using
--   jobs_active_match_covering_remote_eligibility_idx") cannot pass once this index is present, and that is a
--   change for its owner, not a reason to leave this unbuilt.
--
-- Cost accepted knowingly: this is the 50th index on public.jobs. Revisiting rule - if pg_stat_user_indexes shows
-- idx_scan = 0 for jobs_radar_location_groups_idx after a week in which rebuilds ran, drop it. A partial index on
-- 357,668 rows is not the same order of cost as a 262 MB full-table one, but it is not free either.
--
-- Repair safety (CREATE INDEX ... IF NOT EXISTS only checks the NAME, not the definition or its state):
--   a. A same-name index left INVALID or NOT READY by a failed CONCURRENTLY build is renamed to
--      <name>_broken and dropped concurrently, so the CREATE below rebuilds it. The rename takes only a
--      SHARE UPDATE EXCLUSIVE lock.
--   b. Postflight fails loudly unless the index exists, is valid, is ready, is not unique, and has the
--      four key columns in order with verified included. It asserts on pg_index rather than on the
--      pg_get_indexdef text, because the text's parenthesisation is not worth a false failure.
--
-- ROLLBACK (manual):
--   DROP INDEX CONCURRENTLY IF EXISTS public.jobs_radar_location_groups_idx;
-- ============================================================================

-- 0. Leftover from an earlier interrupted build of this same index (no-op on a clean database).
drop index concurrently if exists public.jobs_radar_location_groups_idx_broken;

-- 1. Move aside a same-name index that is invalid, not ready, or not this definition.
do $$
declare
  r record;
begin
  for r in
    select c.relname, i.indisvalid, i.indisready, i.indisunique, i.indnkeyatts
      from pg_index i
      join pg_class c on c.oid = i.indexrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname = 'jobs_radar_location_groups_idx'
  loop
    if not r.indisvalid or not r.indisready or r.indisunique or r.indnkeyatts <> 4 then
      execute format('alter index public.%I rename to %I', r.relname, r.relname || '_broken');
      raise notice 'jobs_radar_location_groups_idx was invalid/not-ready/wrong (% valid=% ready=% unique=% nkeyatts=%); renamed to _broken for the drop below',
        r.relname, r.indisvalid, r.indisready, r.indisunique, r.indnkeyatts;
    end if;
  end loop;
end;
$$;

-- 2. Drop it concurrently (cannot run inside a transaction block either).
drop index concurrently if exists public.jobs_radar_location_groups_idx_broken;

-- 3. Build. The predicate is the function's own WHERE clause, term for term, so the planner can prove
--    the query implies the index predicate and use it for an index-only scan.
create index concurrently if not exists jobs_radar_location_groups_idx
  on public.jobs (location, country_code, remote_scope, remote_eligibility)
  include (verified)
  where is_active = true
    and status = 'active'
    and (source_type is null or source_type <> 'jobspy');

-- 4. Postflight: fail loudly rather than leave a silently invalid index behind.
do $$
declare
  v_valid boolean;
  v_ready boolean;
  v_unique boolean;
  v_keys text[];
  v_included text[];
begin
  select i.indisvalid, i.indisready, i.indisunique,
         (select array_agg(a.attname order by k.ord)
            from unnest(i.indkey[0:i.indnkeyatts-1]) with ordinality as k(attnum, ord)
            join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum),
         (select array_agg(a.attname order by k.ord)
            from unnest(i.indkey[i.indnkeyatts:array_length(i.indkey,1)]) with ordinality as k(attnum, ord)
            join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum)
    into v_valid, v_ready, v_unique, v_keys, v_included
    from pg_index i
    join pg_class c on c.oid = i.indexrelid
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname = 'jobs_radar_location_groups_idx';

  if v_valid is null then
    raise exception 'jobs_radar_location_groups_idx does not exist after the build';
  end if;
  if not v_valid or not v_ready then
    raise exception 'jobs_radar_location_groups_idx exists but is invalid=% ready=% - drop it concurrently and rerun', v_valid, v_ready;
  end if;
  if v_unique then
    raise exception 'jobs_radar_location_groups_idx is unique; it must not be';
  end if;
  if v_keys is distinct from array['location','country_code','remote_scope','remote_eligibility']::text[] then
    raise exception 'jobs_radar_location_groups_idx key columns are % - expected location, country_code, remote_scope, remote_eligibility', v_keys;
  end if;
  if v_included is distinct from array['verified']::text[] then
    raise exception 'jobs_radar_location_groups_idx included columns are % - expected verified', v_included;
  end if;
  raise notice 'jobs_radar_location_groups_idx is valid, ready, non-unique, keys %, included %', v_keys, v_included;
end;
$$;

-- Verify after applying:
--   select c.relname, i.indisvalid, i.indisready, pg_size_pretty(pg_relation_size(c.oid)) as size,
--          pg_get_indexdef(c.oid)
--     from pg_index i join pg_class c on c.oid = i.indexrelid
--    where c.relname = 'jobs_radar_location_groups_idx';
--   -- expect: valid=t, ready=t, size ~25-30 MB.
--
-- Then the three measurements:
--   1. EXPLAIN (FORMAT JSON) on the function's body should now show an Index Only Scan on
--      jobs_radar_location_groups_idx with no heap fetch; then one timed call from the client.
--   2. pg_stat_statements calls for queryid -7024060434389469473 should start incrementing again.
--      That is the proof the fallback stopped being used - but read it against the rebuild log's
--      `read path=groups` line, because a cancelled statement may never be counted there at all.
--   3. The next rebuild's wall time, against the 15m05s and 18m08s the workflow records.
