# Real-PostgREST evidence for source visibility

`sourceVisibility.postgrest.test.ts` replays `recorded.json` in CI. The recordings come from a **local** run:
PostgREST 16.6 (official `postgrest-v16.6-windows-x86-64.zip`, sha256 `77c9e51d…f115ea`) in front of
PostgreSQL 17.12 (`@embedded-postgres/windows-x64@17.12.0-beta.19`), both on 127.0.0.1. No production database.

Re-record after changing any filter the test drives:

1. Start Postgres on 127.0.0.1:54329 (trust auth) and load `schema.sql` as `postgres`.
2. `postgrest postgrest.conf` (listens on 127.0.0.1:54330; the JWT secret is local-only).
3. `POSTGREST_URL=http://127.0.0.1:54330 RECORD=1 npx vitest run src/lib/jobs/__tests__/sourceVisibility.postgrest.test.ts`
4. Run it again without `RECORD` (live) and without `POSTGREST_URL` (replay): both must pass.

## Provenance of the current recording (one vocabulary for a category slug)

`recorded.json` was re-recorded in CI, not edited by hand, by `.github/workflows/postgrest-rerecord.yml`
(run 48957626170 on branch `cm/one-vocabulary`):

- PostgREST 16.6 (`postgrest-v16.6-linux-static-x86-64.tar.xz`) in front of the `postgres:17` service container on
  the runner, both on 127.0.0.1. Production was not contacted. Schema is `schema.sql` in this directory, loaded into a
  fresh cluster by the job.
- Sequence in one job: `RECORD=1`, then a live run (requests compared against the same server), then a replay run with
  no server. All three passed before the file was uploaded, and the committed file is that artifact unchanged.
- REPLAY proves only that the routes still send the recorded requests and handle the recorded responses. This
  recording is local PostgREST semantics, not a production claim.

The re-record was needed because `category=data` now sends one vocabulary for the slug: the `data` and `data-analytics`
lists are one array, and the clause is `category.in.(...)` plus whole-word `imatch` phrases instead of the old
`title.ilike.%data %` substring. The recorded answer for `category=data&location=remote` is unchanged at two rows -
103 Senior Data Engineer and 108 Database Administrator - which is why "database" is in the list.
