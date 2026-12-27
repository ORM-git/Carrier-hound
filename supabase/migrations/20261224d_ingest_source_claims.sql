-- One claim per board, across both ingest lanes (24 Dec 2026)
--
-- WHY. The TypeScript lane and the Python lane fetch overlapping boards with different normalisations and neither
-- knows what the other is doing. Measured over the 24 hours to 24 Dec 05:30Z: six windows had a run of each lane alive
-- at once. Two had both lanes working. In one of them the Python run fetched greenhouse:airbnb (198 rows) and
-- greenhouse:figma (152) minutes after the TypeScript run had written the same boards, and its set-diff found EVERY
-- one of the 350 rows different: airbnb 0 updated on its two previous runs, 198 updated here; figma 0, then 152. Two
-- different versions of the same posting, in front of a reader, decided by which lane ran last.
--
-- WHAT THIS IS. A board-level claim, shared by both lanes: a run claims the boards it is about to fetch, skips the
-- ones another live run holds, and releases them when it is done. It removes the concurrent case only. It does NOT
-- stop the two lanes taking turns rewriting each other on successive visits - that needs a cadence rule reading
-- last_visited_at, which this table carries from the start so the rule can be added later without a second migration.
--
-- WHY BOARD AND NOT SHARD. A shard-keyed lease would not have prevented the case above. The Python lane is not a
-- shard of the same partition: it runs type cohorts (workday / non-workday) over about 30 of the biggest boards, and
-- those boards sit inside most TypeScript shards. Two runs can hold different shard numbers and still fetch the same
-- board at the same moment. The unit that has to be exclusive is the board.
--
-- COST. One claim call and one release call per run, batched: about 15 of each for a 1,500-board TypeScript fire and
-- one for a 30-board Python run, against a 100-minute deadline that already spends 5-6 round trips per source.
--
-- NOT APPLIED. Owner SQL. Both lanes are unchanged until the functions exist and the code's flag is on.
--
-- ROLLBACK (manual): both lanes keep working with the flag off, so the rollback is the flag plus this file, in that
-- order.
--   1. turn INGEST_SOURCE_CLAIMS off in both workflows (or leave it off: it is off at merge);
--   2. drop function if exists public.ingest_release_sources(text[], text);
--   3. drop function if exists public.ingest_claim_sources(text[], text, text, integer);
--   4. drop table if exists public.ingest_source_claims;
-- Dropping the table loses only claims in flight and the last_visited_at history, which nothing reads yet. Do not drop
-- it while a fire is running: the claims of that fire vanish and its release is a no-op, which is the same state the
-- lanes were in before this existed.

create table if not exists public.ingest_source_claims (
  source_id          text        primary key,
  run_id             text        not null,
  lane               text        not null check (lane in ('ts', 'python')),
  claimed_at         timestamptz not null default now(),
  -- A claim is live until this instant. The claimer sets it to now() + the run's own maximum lifetime (120 minutes,
  -- the ingest job timeout), so a killed runner blocks a board for at most one cycle and no reaper is needed: an
  -- expired claim is simply claimable again.
  expires_at         timestamptz not null,
  -- Written on release. Nothing reads them yet; they exist so the cadence rule that stops the alternating rewrite is
  -- a rule over columns that already hold history, not a migration on a table both lanes are writing to.
  last_visited_at    timestamptz,
  last_visited_lane  text
);

alter table public.ingest_source_claims enable row level security;
revoke all on public.ingest_source_claims from public, anon, authenticated;

-- Take the claims this run may have. Insert-or-fail, never read-then-write: the rows that come back are the boards
-- this run may fetch, and the ones that do not come back are held by another live run. A claim is takeable when it
-- has expired, and re-taking your own claim is a no-op refresh so a retried call is safe.
create or replace function public.ingest_claim_sources(
  p_sources     text[],
  p_run         text,
  p_lane        text,
  p_ttl_seconds integer default 7200
)
returns setof text
language sql
security definer
set search_path = public
as $$
  insert into public.ingest_source_claims as c (source_id, run_id, lane, claimed_at, expires_at)
  select s, p_run, p_lane, statement_timestamp(),
         statement_timestamp() + make_interval(secs => greatest(coalesce(p_ttl_seconds, 7200), 60))
    from unnest(p_sources) as s
   where s is not null and btrim(s) <> ''
  on conflict (source_id) do update
     set run_id     = excluded.run_id,
         lane       = excluded.lane,
         claimed_at = excluded.claimed_at,
         expires_at = excluded.expires_at
   where c.expires_at <= statement_timestamp()  -- an expired claim may be taken. Statement time, not transaction
                                               -- time: now() is frozen at BEGIN, so two statements in one transaction
                                               -- compare equal and a claim released by the first is not takeable by
                                               -- the second. The boundary is inclusive because release stamps
                                               -- expires_at with the same clock, and a claim is expired at its own
                                               -- instant.
      or c.run_id = excluded.run_id            -- re-claiming your own is a refresh, not a steal
  returning c.source_id;
$$;

-- Release what this run holds, and record the visit. A release by a run that does not hold the claim is a no-op, so a
-- run whose claim expired mid-flight cannot stamp a visit it did not make.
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

revoke all on function public.ingest_claim_sources(text[], text, text, integer) from public, anon, authenticated;
revoke all on function public.ingest_release_sources(text[], text) from public, anon, authenticated;
grant execute on function public.ingest_claim_sources(text[], text, text, integer) to service_role;
grant execute on function public.ingest_release_sources(text[], text) to service_role;

-- Read-only, after a fire: who holds what, and which boards were visited in the last hour by which lane.
--   select lane, count(*) filter (where expires_at > now()) as held, count(*) as rows from public.ingest_source_claims group by lane;
--   select last_visited_lane, count(*) from public.ingest_source_claims
--    where last_visited_at > now() - interval '1 hour' group by 1;
