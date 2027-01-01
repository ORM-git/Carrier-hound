# Real-PostgREST evidence for source visibility

`sourceVisibility.postgrest.test.ts` replays `recorded.json` in CI. The recordings come from a **local** run:
PostgREST 16.6 (official `postgrest-v16.6-windows-x86-64.zip`, sha256 `77c9e51d…f115ea`) in front of
PostgreSQL 17.12 (`@embedded-postgres/windows-x64@17.12.0-beta.19`), both on 127.0.0.1. No production database.

Re-record after changing any filter the test drives:

1. Start Postgres on 127.0.0.1:54329 (trust auth) and load `schema.sql` as `postgres`.
2. `postgrest postgrest.conf` (listens on 127.0.0.1:54330; the JWT secret is local-only).
3. `POSTGREST_URL=http://127.0.0.1:54330 RECORD=1 npx vitest run src/lib/jobs/__tests__/sourceVisibility.postgrest.test.ts`
4. Run it again without `RECORD` (live) and without `POSTGREST_URL` (replay): both must pass.

## Two exchanges restored from an earlier recording (the signed-in feed reads the text again, 1 Jan 2027)

Rows 345 and 629: a signed-in page reads `job_id,description_text` where it read `job_id,description_chars`, so the two
service-role exchanges on `job_descriptions` became stale. They were **not** re-recorded. Both requests, byte for byte, and
both answers are the ones in `recorded.json` at `39eebde34` (27 Dec), from the last recording in which the route asked for
the text. `schema.sql` has gained a column, a table and grants since then, and no `job_descriptions` row, so the recorded
answer (`[]`) is still what the server would give. The anonymous read did not change. To replace this with a fresh recording, run
`.github/workflows/postgrest-fixture-record.yml` on the branch.

## Provenance of the current recording (the Free reads ask for the years pair, 25 Dec)

Re-recorded because #3607 adds `experience_years_min`/`experience_years_max` to the selects a Free reader's rows come
from: `PUBLIC_SELECT_COLUMNS` in `src/lib/jobs/service.ts` and the four non-Pro selects in
`src/app/api/jobs/search/route.ts`. Four recorded exchanges carry those selects, so all four became stale at once and
the harness failed on its four route cells plus its own "no stale evidence" check. That is the harness working: a
changed select must not pass on the old evidence.

- Recorded by `.github/workflows/postgrest-fixture-record.yml` (workflow_dispatch, ref `fix/free-years-chip`), which
  supplies the local stack the manual steps above describe: Postgres 17 as a service container, the pinned PostgREST
  16.6 static binary (sha256 verified), this directory's `schema.sql`. Production was not contacted.
  Run: https://github.com/ORM-git/Carrier-hound/actions/runs/51819722533
- Sequence, all three green in that run: RECORD=1, then a LIVE run (requests go to the local PostgREST and are
  compared), then a REPLAY run (exactly what CI does).
- What changed in `recorded.json`: **four exchanges, each because its select now asks for the pair**, and nothing else.
  The other twelve are identical in status and body.
  - `GET /jobs` service_role, `category=in.(data…)` + `location=remote`, `limit=101`, `prefer=count=estimated` - the
    "search service (jobs) + category=data + location=remote" cell. Select gains the pair.
  - `GET /jobs` service_role, `workModel=remote,hybrid`, `limit=51` - the "search service + workModel=remote,hybrid"
    cell. Select gains the pair.
  - `GET /jobs_public` anon, `category=in.(ai…)`, `limit=51`, `prefer=count=exact` - the "search anon (jobs_public) +
    category=ai" cell. Select gains the pair.
  - `GET /jobs_public` anon, `remote=eq.true`, `limit=51` - the "search anon + remoteOnly=true" cell. Select gains the
    pair.
- Every filter, limit, ordering, role and header in those four requests is unchanged, and the four answers are the same
  rows as before: the new columns come back `null` on every row, because the seed rows state no years - which is what
  most active production rows do.
- Fixture change that went with it: `schema.sql`'s `jobs_public` view now carries the pair, as production's view has
  since 2026-12-25T16:15:45Z. Without them the re-record answered 400
  "column jobs_public.experience_years_min does not exist" and would have pinned a 503 as if the route were broken.

## Provenance of the current recording (the ranked pool reads 500 rows, 20 Dec)

Re-recorded because the ranked pool changed from 1,000 rows to 500 (`RECOMMENDED_POOL_SIZE` in
`src/app/api/jobs/recommended/route.ts`, owner, 19 Dec, on the performance lane's numbers: 636ms at 1,000 rows against
317ms at 500). Every recorded exchange on the recommended route carries `limit=` in its key, so all of them became
stale at once and the harness failed on four cells plus its own "no stale evidence" check. That is the harness working:
a changed filter must not pass on the old evidence.

- PostgREST 16.6 (`/tmp/pgr/postgrest`, the static linux x86_64 build already pinned above) in front of PostgreSQL 17.12
  (`@embedded-postgres/linux-x64@17.12.0-beta.19`), both on 127.0.0.1, with this directory's own `postgrest.conf`
  (JWT secret all zeroes, `db-anon-role = anon`). Production was not contacted; the cluster is the same local one that
  carries `schema.sql`.
- Sequence: RECORD=1 run, then a LIVE run (requests go to the local PostgREST and are compared), then a REPLAY run (no
  server). 9/9 tests passed in each mode.
- What changed in `recorded.json`: the request keys only. Ten exchanges move from `limit=1000` to `limit=500` and the
  recorded bodies are what the local PostgREST answered for those. No filter, no column list and no ordering changed.

## Provenance of the current recording (work-model label consistency)

`recorded.json` was re-recorded against a real local stack, not edited by hand:

- PostgREST 16.6 (static linux x86_64 build) in front of PostgreSQL 17.12 (embedded-postgres), both on 127.0.0.1.
  Production was not contacted. Schema is `schema.sql` in this directory, loaded into a fresh cluster.
- Sequence: RECORD=1 run, then a LIVE run (requests go to the local PostgREST and are compared), then a REPLAY run
  (no server). 8/8 tests passed in each mode. A second RECORD produced no diff.
- REPLAY proves only that the routes still send the recorded requests and handle the recorded responses. It is not a
  new live run. This recording is local PostgREST semantics, not a production claim.

## Provenance of the current recording (category pages are exact, 12 Dec)

Re-recorded because the category filter changed: `category=<slug>` no longer ORs a title term list, so every recorded
exchange carrying a category filter became stale, and the harness failed on all four of them plus its own
"no stale evidence" check. That is the harness working - a changed filter must not pass on the old evidence.

- PostgREST 16.6 (`postgrest-v16.6-linux-static-x86-64.tar.xz`, sha256
  `335ea29f00145705fb569b1268b9c8e53d062f8f6f9188192e92ea3781d2dca1`, downloaded from the official GitHub release;
  the archive contains only the `postgrest` binary) in front of PostgreSQL 17.12
  (`@embedded-postgres/linux-x64@17.12.0-beta.19`, the same version the Windows provenance pins), both on 127.0.0.1.
  Production was not contacted.
- Sequence: RECORD=1 run, then a LIVE run, then a REPLAY run. 8/8 in each mode.
- Fixture change that went with it: four rows had a stored category that disagreed with their title (101 "Machine
  Learning Engineer" and 106 "LLM Engineer" were engineering and NULL, 103 "Senior Data Engineer" and 108 "Database
  Administrator" were engineering). They were in the category=ai and category=data results only because the old title
  fallback said so. Their stored categories are now the ones the filters ask for, so the fixture looks like the data
  instead of like the fallback's output.

## Provenance of the current recording (a location filter over-fetches, 17 Dec)

Re-recorded because `src/app/api/jobs/search/route.ts` now sends a location filter down the same bounded
over-fetch branch the eligibility and skill filters already use: `locationAdmitsRow` is an in-memory row match, so
reading only `pageSize + 1` raw rows let the page be cut before the match ran. The list request for
`category=data&location=remote&pageSize=50` therefore asks for `limit=101` instead of `limit=51`. One exchange was
re-keyed and no recorded body changed; the id-list order in two hydration keys is the harness's own canonical form.

- Stack and sequence: the manual workflow `.github/workflows/postgrest-fixture-record.yml` (Postgres 17 service,
  PostgREST 16.6 static binary pinned by sha256, `schema.sql` loaded into a fresh cluster, `TZ=UTC`), run
  50085604502 on head `6ccb91cd`: RECORD=1, then a LIVE run, then the REPLAY run CI uses. 9/9 tests passed in each
  mode. Production was not contacted.
- The scenario reads one window, not five: the seed holds two rows for it, so the first window ends the loop.

## Provenance of the current recording (unindexed filters ask for an estimated count, 20 Dec)

Re-recorded because `searchCountMode` now honours `hasUnindexedFilter`: a filtered search with no keyword asks the
server for `Prefer: count=estimated` instead of `count=exact`. Two recorded exchanges carried `count=exact` for shapes
that are now estimated, so the harness reported them as never verified and dropped them from the exercised set (13
recorded, 11 exercised). That is the harness working - a changed request must not pass on the old evidence.

- Stack: PostgREST 16.6 (`postgrest-v16.6-linux-static-x86-64.tar.xz`, sha256
  `335ea29f00145705fb569b1268b9c8e53d062f8f6f9188192e92ea3781d2dca1`) in front of PostgreSQL 17.12
  (`@embedded-postgres/linux-x64@17.12.0-beta.19`), both on 127.0.0.1, `schema.sql` loaded into a fresh cluster.
  Production was not contacted.
- Sequence: RECORD=1, then a LIVE run against the local server, then the REPLAY run CI uses. 9/9 tests passed in each
  mode.
- What changed in the fixture: two keys, both now carrying `prefer=count=estimated` - `/api/jobs/search` service with
  `category=data&location=remote`, and `/api/jobs/search` service with `workModel=remote,hybrid`. No recorded body
  changed; the diff is those two key lines and their bodies.
