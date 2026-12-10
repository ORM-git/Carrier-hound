# Real-PostgREST evidence for source visibility

`sourceVisibility.postgrest.test.ts` replays `recorded.json` in CI. The recordings come from a **local** run:
PostgREST 16.6 in front of PostgreSQL 17.12, both on 127.0.0.1. No production database.

Re-record after changing any filter the test drives:

1. Start Postgres on 127.0.0.1:54329 (trust auth) and load `schema.sql` as `postgres`.
2. `postgrest postgrest.conf` (listens on 127.0.0.1:54330; the JWT secret is local-only).
3. `POSTGREST_URL=http://127.0.0.1:54330 RECORD=1 npx vitest run src/lib/jobs/__tests__/sourceVisibility.postgrest.test.ts`
4. Run it again without `RECORD` (live) and without `POSTGREST_URL` (replay): both must pass.
5. Run `RECORD=1` a second time and diff `recorded.json`: it must be byte-identical, or something in the request
   depends on wall-clock time and the key needs normalising before it can be replayed.

## Provenance of the current recording

`recorded.json` was re-recorded against a real local stack, not edited by hand, on 10 Dec 2026 (IST):

- PostgreSQL 17.12 (`@embedded-postgres/linux-x64@17.12.0-beta.19`, x86_64 linux) in a fresh cluster on
  127.0.0.1:54329 (trust auth), loaded once from `schema.sql` in this directory; PostgREST 16.6
  (`postgrest-v16.6-linux-static-x86-64.tar.xz`, official release) on 127.0.0.1:54330 with `postgrest.conf`
  unchanged. Production was not contacted.
- Sequence: `RECORD=1`, then LIVE (`POSTGREST_URL` set, no `RECORD`), then REPLAY (no `POSTGREST_URL`). 8/8
  tests passed in each mode, and a second `RECORD` produced a byte-identical file.
- What changed: page 1 of a filtered search now carries the bounded-window floor (`posted_at=gte.…`) and
  date order, so the two anonymous page-1 exchanges that take the windowed path are new keys. No recorded
  exchange was removed. The floor is stable rather than clock-dependent because the harness pins `Date` to
  2026-11-25T00:00:00Z, which makes it `2026-11-18T00:00:00.000Z` on every run; the keys stay byte for byte,
  so no placeholder normalisation is needed. The seed rows (2026-11-24) sit inside that 7-day window, so page 1
  returns the same ids as before; only their order changed, and the assertions compare sets.
- REPLAY proves only that the routes still send the recorded requests and handle the recorded responses. It is
  not a new live run. This recording is local PostgREST semantics, not a production claim.
