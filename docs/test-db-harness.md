# Offline test-database harness (`scripts/db-harness.ts`)

`test:all` has 20 DB-capable suites (db-read, db-write and db-anon-write-attempt in `scripts/suite-runner.ts`). Without a test database, the guard in `scripts/lib/test-guard.cjs` blocks them. The harness gives them an ephemeral local database instead. It never connects to a real project.

## Design

The Supabase CLI starts a throwaway local stack (Postgres, PostgREST, GoTrue and Kong, in Docker) on loopback ports only. The configuration is `tests/db-harness/supabase/config.toml`, and no remote project is linked.

The harness then applies these, in a fixed order, through `psql` inside the db container:
1. `supabase/schema.sql`
2. the same `jobs_public` placeholder the PGlite test uses
3. every `supabase/migrations/*.sql`, sorted (none skipped today; a skip needs a named reason in `SKIPPED_MIGRATIONS`)
4. the committed seeds in `tests/db-harness/seed/*.sql`

The harness takes its target only from `supabase status` for this local project, and it refuses any API URL that is not loopback. It writes `tests/db-harness/.harness.env`, which `scripts/suite-runner.ts` loads automatically.

The guard authorizes DB suites only when `CM_DB_HARNESS=local` and the target is `localhost`, `127.0.0.1` or `[::1]`:
- The production ref stays denied first.
- The remote allowlist stays empty.
- Child suites get back only the loopback URL, the local stack's keys and `TEST_DB=1`. Every other stripped secret stays stripped.
- The network preload still blocks any non-loopback host.

## Seeds (SYNTHETIC)

Plain SQL files under `tests/db-harness/seed/`, applied in name order. Each starts with `-- SYNTHETIC`. URLs are on `*.example` only; ids are md5-derived; timestamps are fixed.

| file | contents |
|---|---|
| `010_jobs.sql` | 15,294 generated active jobs. They include the per-company quotas `verify-search-worldwide.js` asserts, 30 senior cloud roles at distinct companies for the top-10 checks, India-remote rows, and 60 well-scaled USD salary rows. |
| `020_auth_users.sql` | 4 local GoTrue users (the emails and password the suites already hardcode; fixed bcrypt salt), plus their identities |
| `030_subscriptions.sql` | 2 active manual subscriptions (Pro); the "+free" user has none |
| `900_normalize_timestamps.sql` | resets clock-default timestamps written during setup to the fixed harness date, with user triggers off, so two setups dump identically |

## Run it

The harness needs Docker and the Supabase CLI.

```
npx tsx scripts/db-harness.ts up        # start, apply, write tests/db-harness/.harness.env
npm run test:all                        # DB suites now run against the harness
npx tsx scripts/db-harness.ts dump tests/db-harness/out/dump-1.sql
npx tsx scripts/db-harness.ts reset     # fresh database, applied again
npx tsx scripts/db-harness.ts down      # stop (no backup), remove .harness.env
```

Offline self-test, which needs no Docker and also runs in `test:all`: `npx tsx scripts/test-db-harness.ts`. It covers:
- guard authorization, plus mutations at non-loopback URLs;
- the child environment;
- `supabase status` parsing;
- apply order and seed markers;
- an AST scan for network calls, with a negative control.

## CI

`.github/workflows/db-harness-pr.yml` runs only on `pull_request` when the head branch is `feat/offline-test-db-harness`. Its steps:
1. the self-test
2. two setups with a dump compared byte for byte
3. a mutation step in which all 20 real DB suites must be blocked at a non-loopback URL
4. `test:all`

It uploads `tests/db-harness/out/` as the `db-harness-results` artifact.

## Limits

- **Local proof only.** The harness does not show which migrations production has applied. For example, the repo's `search_vector` is a generated column, which may differ from production's shape.
- **Some suites assert nothing.** Several DB suites only print results; with data they run their queries, but they pass on exit code alone.
- **`scripts/test-insert.ts` was fixed in this PR,** after the harness exposed two bugs. It now uses a uuid `id`, keeping the marker in `source_job_id`. Its upsert uses ingest's `source,source_job_id` arbiter instead of `apply_url`, which has only a partial unique index that PostgREST cannot infer. A read-back then proves the row was updated in place.
