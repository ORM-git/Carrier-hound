-- The job-function filter RPC: three indexes and a query shape that survives PostgREST's generic plans.
--
-- Measured on the live database, 22 Dec 2026, before this change:
--   narrow section (34 rows)  25.5s wall, 23,734 ms of database time, 261,131 buffers read
--   wide category (132,968)   26.1s
--   wide section  (63,645)    28.6s
-- The cost did not depend on the filter, which is the signature of a scan. There was no index on
-- jobs.job_function_category or jobs.job_function_section, and the function carried `SET search_path TO ''`, which
-- stopped the planner inlining it: the caller's LIMIT and ORDER BY could never reach the query inside, so a 34-row
-- answer was built by scanning 764k rows and then materialising the whole set for the caller.
--
-- Two changes, and each was measured on its own:
--
-- 1. Indexes shaped for the feed's own order, so the caller's ORDER BY + LIMIT can be served by a walk instead of a
--    sort. Partial on the column being present and on is_active.
--
--    The predicate must be implied by the function's WHERE clause or the index is invisible to it. The first pair
--    built here carried `status = 'active'` as well, copied from the neighbouring indexes, and were unusable: the
--    function filters is_active only, the caller applies status outside it, so the predicate was not implied. If you
--    add a partial index for this RPC, check what the function actually filters.
--
-- 2. The function rewritten as one branch per filter combination, schema-qualified, with no SET clause, so it inlines.
--    The `p_x IS NULL OR ...` guards in the old body could not be folded under a generic plan, which is what PostgREST
--    uses once a statement has been executed five times: the plan then falls back to a full scan of is_active. Each
--    branch carries a real index condition, so the plan no longer depends on which arguments are NULL.
--
--    The pill branch is driven from job_function_pill_map instead of asking, per active row, whether the map contains
--    the title. The old shape was 764k primary-key lookups to answer a question about 3,442 map rows, and it was the
--    one branch no index could reach: 15.8s, cancelled at the 15s ceiling on the REST route, on every call.
--
-- Measured after, through PostgREST, six consecutive calls per case, route's own shape (order posted_at desc nulls
-- last, id desc, limit 200):
--   narrow section  0.70 0.70 0.28 0.26 0.27 0.83 s, 34 rows
--   wide category   0.69 0.45 0.43 0.43 0.43 0.39 s, 200 rows
--   wide section    0.92 0.35 0.33 0.35 0.33 0.38 s, 200 rows
--   pill only       0.86 0.84 0.83 0.81 0.34 0.79 s, 200 rows
--   category + pill 0.33 0.82 0.74 0.32 0.34 0.32 s, 200 rows
--
-- Equivalence against the original predicate on the live data, and no row returned twice:
--   section only                34 / 34
--   category only          132,968 / 132,968
--   category + section      26,946 / 26,946
--   pill only                5,696 / 5,696
--   Product + pill           5,696 / 5,696
--   all three null           0 (refused inside the function, see the last branch)
--
-- Built concurrently, one at a time: a plain build holds a write lock on jobs for the whole rebuild, which on a live
-- 764k-row table is the same mistake the reindex function makes.

create index concurrently if not exists jobs_active_section_feed_idx
  on public.jobs (job_function_section, posted_at desc nulls last, id desc)
  where is_active and job_function_section is not null;

create index concurrently if not exists jobs_active_category_feed_idx
  on public.jobs (job_function_category, posted_at desc nulls last, id desc)
  where is_active and job_function_category is not null;

-- The pill lookup's index: the map stores a title key, jobs stores a title, and the match is the normalised form of it.
create index concurrently if not exists jobs_active_title_key_category_idx
  on public.jobs (lower(btrim(title)), job_function_category)
  where is_active and job_function_category is not null;

create or replace function public.jobs_matching_job_function_filter(
  p_category text[] default null::text[],
  p_section  text[] default null::text[],
  p_pill     text[] default null::text[])
 returns setof public.jobs
 language sql
 stable
as $function$
  -- Pill set: driven from the map, one index lookup into jobs per (title_key, category) pair.
  --
  -- `offset 0` is load-bearing, not noise. A plain join, or a lateral without it, is flattened by the planner into a
  -- hash join: seq scan of 764k jobs against 3,442 map rows, measured 10.7s, because the cost model has no statistics
  -- for the lower(btrim(title)) expression and so cannot see that the expression index is the cheap side. The offset
  -- blocks the pull-up, the join stays a nested loop, and the same read is 73ms.
  --
  -- The DISTINCT keeps this a semi-join: one pill value can map several title keys and several pill values can map the
  -- same key, and neither may return the same job twice.
  select j.*
  from (
    select distinct p.title_key, p.category
    from public.job_function_pill_map p
    where p.pill = any (p_pill)
  ) k
  cross join lateral (
    select *
    from public.jobs j
    where lower(btrim(j.title)) = k.title_key
      and j.job_function_category = k.category
      and j.is_active
      and (p_category is null or j.job_function_category = any (p_category))
      and (p_section  is null or j.job_function_section  = any (p_section))
    offset 0
  ) j
  where p_pill is not null
  union all
  -- No pill: one branch per combination of the two filters that have an index on jobs. The guards decide WHICH branch
  -- returns rows; they are not what makes the branch index-usable.
  select j.* from public.jobs j
   where p_pill is null and p_category is not null and p_section is not null
     and j.is_active
     and j.job_function_category = any (p_category)
     and j.job_function_section  = any (p_section)
  union all
  select j.* from public.jobs j
   where p_pill is null and p_category is not null and p_section is null
     and j.is_active
     and j.job_function_category = any (p_category)
  union all
  select j.* from public.jobs j
   where p_pill is null and p_category is null and p_section is not null
     and j.is_active
     and j.job_function_section = any (p_section)
  union all
  -- All three arguments null: refuse, do not perform.
  --
  -- This branch used to be `where ... and j.is_active`, i.e. a scan of the whole active set, safe only because the route
  -- never calls the RPC without a filter. "Never" is how a full-corpus scan eventually happens: a new code path, a
  -- request that skips the argument assembly, a debug call. A function that is dangerous when misused returns nothing
  -- when misused, and the caller who wants every row can say so with a filter that means it.
  select j.* from public.jobs j where false;
$function$;

-- Every function a migration creates revokes the default grant in the same statement block: Postgres grants EXECUTE to
-- PUBLIC, and PostgREST exposes what the requesting role can execute. This function is the site's, through the service
-- key only.
revoke execute on function public.jobs_matching_job_function_filter(text[], text[], text[]) from public, anon, authenticated;
grant  execute on function public.jobs_matching_job_function_filter(text[], text[], text[]) to service_role;
