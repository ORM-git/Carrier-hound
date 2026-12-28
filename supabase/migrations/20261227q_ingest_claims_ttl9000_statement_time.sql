-- ============================================================================
-- Migration: 20261227q_ingest_claims_ttl9000_statement_time.sql
-- Status:    APPLIED 2026-12-27 - ledger sha256 ec585bb1d303ad2d9b40a0706fa0de0f657bb0d3fd1399121c3cd3c866fa63c4
--            The earlier revision said NOT APPLIED and was true when it was written:
--            the file was applied afterwards and recorded in public.schema_migrations
--            under that sha. The only thing wrong here was the header.
-- Letter assigned by the keeper 27 Dec 2026 (ledger), after 20261227f was found taken on a branch tip
-- by 20261227f_job_expiry_candidates_cursor.sql (#3812).
-- Record after applying, one statement at a time, in order:
--   node scripts/record-migration.cjs 20261227q_ingest_claims_ttl9000_statement_time
--
-- Supersedes two cards: #3789 (cm/claims-ttl-9000) and #3791
-- (cm/claims-release-boundary-statement-time). Both are open and both edit this file's body.
--
-- Why one file and not two: 20261224d is already applied in production - public.ingest_source_claims
-- exists live - so its body is history. Editing it makes a fresh replay diverge from production with
-- nothing in the repo showing it. Both changes also target the same two functions, so two files would
-- have to land in order and the second would silently revert the first if it was written against the
-- wrong body. One file cannot be landed out of order.
--
-- What it carries, from both diffs:
--   1. p_ttl_seconds default 7200 -> 9000, and the body's coalesce fallback with it. 150 minutes is the
--      140-minute ingest job timeout plus ten, so a claim cannot expire while the job that holds it is
--      still allowed to run.
--   2. now() -> statement_timestamp() on the claim insert and on the release update, and the takeability
--      boundary < now() -> <= statement_timestamp().
--
-- Comments stay inside the bodies. The 20261224 stamp card required comment-free bodies because a
-- production digest claim existed for those functions; neither of these two has one, so the reasoning
-- belongs next to the code it explains.
--
-- ROLLBACK (manual, restores 20261224d's bodies exactly):
--   re-apply the two create-or-replace blocks from 20261224d_ingest_source_claims.sql
--   and drop the column comment:
--   comment on column public.ingest_source_claims.expires_at is null;
-- ============================================================================

-- 1. Claim: statement time on both sides of the insert, an inclusive boundary, and the 150-minute default.
create or replace function public.ingest_claim_sources(
  p_sources     text[],
  p_run         text,
  p_lane        text,
  p_ttl_seconds integer default 9000
)
returns setof text
language sql
security definer
set search_path = public
as $$
  insert into public.ingest_source_claims as c (source_id, run_id, lane, claimed_at, expires_at)
  select s, p_run, p_lane, statement_timestamp(),
         statement_timestamp() + make_interval(secs => greatest(coalesce(p_ttl_seconds, 9000), 60))
    from unnest(p_sources) as s
   where s is not null and btrim(s) <> ''
  on conflict (source_id) do update
     set run_id     = excluded.run_id,
         lane       = excluded.lane,
         claimed_at = excluded.claimed_at,
         expires_at = excluded.expires_at
   where c.expires_at <= statement_timestamp()  -- an expired claim may be taken. Statement time, not transaction
                                                -- time: now() is frozen at BEGIN, so two statements in one
                                                -- transaction compare equal and a claim released by the first is
                                                -- not takeable by the second. The boundary is inclusive because
                                                -- release stamps expires_at with the same clock, and a claim is
                                                -- expired at its own instant.
      or c.run_id = excluded.run_id             -- re-claiming your own is a refresh, not a steal
  returning c.source_id;
$$;

-- 2. Release: statement time, so the instant stamped is the statement's and matches the boundary above.
create or replace function public.ingest_release_sources(
  p_sources text[],
  p_run     text
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_released integer;
begin
  update public.ingest_source_claims c
     set expires_at        = statement_timestamp(),
         last_visited_at   = statement_timestamp(),
         last_visited_lane = c.lane
   where c.source_id = any (p_sources)
     and c.run_id = p_run;
  get diagnostics v_released = row_count;
  return v_released;
end;
$$;

-- 3. The column comment from #3789. 20261224d creates the table with `create table if not exists`, so a
--    comment written inside that block never lands on the existing table - it has to be set here.
comment on column public.ingest_source_claims.expires_at is
  'A claim is live until this instant. The claimer sets it to now() + the run''s own maximum lifetime (150 minutes: the 140-minute ingest job timeout plus ten), so a killed runner blocks a board for at most one cycle and no reaper is needed: an expired claim is simply claimable again. Both lanes pass this explicitly; the function''s default is the same number so a caller that omits it cannot get a claim shorter than the job that holds it.';

-- 4. Privileges are unchanged by create-or-replace; restated so the file is complete on its own.
revoke all on function public.ingest_claim_sources(text[], text, text, integer) from public, anon, authenticated;
revoke all on function public.ingest_release_sources(text[], text) from public, anon, authenticated;
grant execute on function public.ingest_claim_sources(text[], text, text, integer) to service_role;
grant execute on function public.ingest_release_sources(text[], text) to service_role;

-- Verify after applying:
--   select p.proname, length(p.prosrc) as prosrc_len, md5(p.prosrc) as prosrc_md5, p.proargnames,
--          pg_get_function_arguments(p.oid) as args
--     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname = 'public' and p.proname in ('ingest_claim_sources','ingest_release_sources');
--   -- expect: args contain "p_ttl_seconds integer DEFAULT 9000", and prosrc contains
--   --         statement_timestamp() three times and no bare now().
