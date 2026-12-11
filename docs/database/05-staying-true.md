# 05 Staying true: how this document is regenerated

**Captured:** 2026-12-11T03:28:38Z (UTC) from the live database of project `szakevhxhwpeskidvtfs`, Postgres 17.6.

**This page describes production as it was at that moment.** A file in `supabase/migrations` is a claim about production, not evidence for it. If the two disagree, this page and the live catalog win, and the disagreement is logged in `04-drift.md`.

**This is the public copy.** Exact row counts for the users, billing and AI tables are withheld, and the verbatim body of the `jobs_public` view is withheld, because this repository is public. Withheld means withheld, not zero: the counts and the view body exist in the private copy of this document. Everything else here is as captured.


## Three commands

    # 1. capture: run every query in queries/ against the live database, write snapshot.json
    SUPABASE_PAT=... python3 scripts/db-doc/generate.py capture

    # 2. build: turn the snapshot plus the code tree into the markdown in docs/database/
    python3 scripts/db-doc/generate.py build --redact

    # 3. check: re-capture and print only what changed since the snapshot this document was built from
    SUPABASE_PAT=... python3 scripts/db-doc/generate.py check

`capture` and `check` need a Supabase personal access token allowed to run the Management API query endpoint for
project `szakevhxhwpeskidvtfs`. `build` needs no network and no token: it reads `snapshot.json` and the checkout.

## Read-only by construction

The runner refuses any statement whose first word is not `SELECT` or `WITH`. The check sits in the same function
that sends the query, so a new query file cannot slip a write in, and there is no second path to the database.

## How a reader can tell how stale this is

- Every page header carries the capture timestamp. If it is older than the last schema change you know about, the
  page is out of date and `check` says by how much.
- `pg_stat_statements` was last reset at 2026-12-08 10:02:34.156692+00. Every scan count counts from that moment, so a zero means "not used
  in this window", not "never used". If the counter is reset again, all the scan evidence is invalidated and the
  header says so.
- Sizes and row counts move with ingest, which runs hourly. They are a snapshot, not a property.

## What `check` prints

For relations, indexes, functions, triggers and policies: how many objects appeared and disappeared since the
snapshot, with names. Empty output means the document still describes production. Non-empty output is the work list.

## Limits, stated so nobody has to discover them

- The code pass is a text scan, not a resolver. An object named through a variable, a template string built at
  runtime, or a generated query is invisible to it, and the object will be reported as used by nothing when it is
  used. The two passes and their gaps are described at the top of `02-objects-and-users.md`.
- The graph in `graphify-out/` is AST-only. It cannot resolve table names from string literals and is not used to
  decide any usage claim on these pages.
- There are no timings here. A plan is not a duration. `pg_stat_statements` is quoted where it exists, and it is
  aggregate, not per-shape.
- Column-level statistics, bloat and per-row data are out of scope.
- The document describes schema and code, not policy. It can tell you what a view masks, not whether it should.

## Making it stay true without anyone remembering

A weekly job that runs `check` and opens an issue when the output is non-empty would keep this honest. It needs a
token in CI, which is a decision for the owner, not something to add quietly.
