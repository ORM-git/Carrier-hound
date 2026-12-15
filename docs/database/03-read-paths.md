# 03 Read paths: what each user-facing read actually asks the database

**Captured:** 2026-12-12T04:23:51Z (UTC) from the live database of project `szakevhxhwpeskidvtfs`, Postgres 17.6.

**This page describes production as it was at that moment.** A file in `supabase/migrations` is a claim about production, not evidence for it. If the two disagree, this page and the live catalog win, and the disagreement is logged in `04-drift.md`.



## How these were produced

For each read below I read the call site, wrote the SQL the Supabase client call turns into, and ran
`EXPLAIN (FORMAT JSON)` on the live database. Nothing was executed: no `ANALYZE`, no query run against production
data. The plans are the planner's choice for these shapes, not timings.

Two caveats. The Management API connection runs as `postgres`; PostgREST runs the same SQL as `anon` or
`authenticated` and may use a prepared statement with a cached plan, so the chosen plan can differ in detail. And a
plan without `ANALYZE` can be wrong about reality; where the plan and the live statistics disagree, the statistics
are quoted in 02.


| read path | what serves `jobs` | planner total cost |
| --- | --- | --- |
