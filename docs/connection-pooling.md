# Connection pooling (Database checklist row 51)

Status: **application side verified by a guard; Supavisor settings are an owner/dashboard fact and are not verified here.**

## How the app reaches the database

Every runtime path (Next.js routes, ingestion scripts, Python scraper, cron runners) talks to Supabase over
HTTPS through PostgREST: `@supabase/supabase-js` in TypeScript and `httpx` in Python. None of them opens a
Postgres wire connection. There is no `pg`, `postgres`, `pg-pool`, `psycopg` or `asyncpg` dependency in
`package.json`, and no source file embeds a `postgres://` DSN.

Consequence: PostgREST holds the database connections, and it already pools them. The app cannot exhaust
`max_connections` by opening its own sessions, and serverless cold starts do not add database connections.

## What a guard now enforces

`scripts/test-no-direct-pg-connections.ts` (offline, registered in suite-runner) fails when:

1. `package.json` (dependencies or devDependencies) lists a Postgres wire driver other than the allow-listed
   `@electric-sql/pglite` (an in-process test database, not a network connection);
2. any file under `src/` or the non-test runtime scripts imports one of those drivers;
3. any such file contains a `postgres://` or `postgresql://` DSN literal.

Adding a driver later is a deliberate change: update the guard and this document, and use the Supavisor
transaction pooler (port 6543, `?pgbouncer=true`-style settings per Supabase docs), never the direct 5432 host.

## Owner checks (dashboard, not verified by this repo)

- Project Settings > Database > Connection pooling: pool mode (transaction) and pool size for the current compute tier.
- Project Settings > API: PostgREST "Max rows" and "Pool size" if exposed for the plan.
- Database > Reports: peak connections against the tier ceiling (`docs/perf/load-run-1000.md` abort rule is >= 80%).

Until the owner confirms these, the row stays PARTIAL on that part.
