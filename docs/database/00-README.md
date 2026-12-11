# CareerMonke database: what exists, what uses it, what nothing uses

**Captured:** 2026-12-11T03:28:38Z (UTC) from the live database of project `szakevhxhwpeskidvtfs`, Postgres 17.6.

**This page describes production as it was at that moment.** A file in `supabase/migrations` is a claim about production, not evidence for it. If the two disagree, this page and the live catalog win, and the disagreement is logged in `04-drift.md`.

Written for the owner. Every number on these pages came from a query run against the live database at the timestamp above; the query text is in `scripts/db-doc/queries/`.

**This is the public copy.** Exact row counts for the users, billing and AI tables are withheld, and the verbatim body of the `jobs_public` view is withheld, because this repository is public. Withheld means withheld, not zero: the counts and the view body exist in the private copy of this document. Everything else here is as captured.


## The rule this document exists to enforce

Three claims reached the owner on 11 December, each produced by reading a repo file or a narrow probe instead of
the database. All three were wrong:

1. "`jobs.created_at` has no index." It has two. `idx_jobs_active_created_at` is 10.3 MB and has been scanned
   7,178 times; `idx_jobs_created_at_all` is 10.1 MB with 30,991 scans. Neither appears in any migration file.
2. "`jobs_public` filters `is_active OR status`." The live view filters `is_active = true` only and masks salary,
   location and currency behind a paid-viewer CTE that reads `subscriptions`. The migration in the repo says
   something different in three separate places.
3. "Three columns of a probe describe the read path." The table under those columns is 3.8 GB and 662,496 rows.

So: **read this document before reading the code, and read the code before trusting a migration file.** Anything
in `supabase/migrations` is a description of what someone intended to run. It is not what is running.

## What is in here

| file | answers |
| --- | --- |
| `00-README.md` | this page: what the document is, how it is built, how to tell how stale it is |
| `01-inventory.md` | every table, view and materialized view with size, row count, RLS state and what the database says it is |
| `02-objects-and-users.md` | every relation, index, function and trigger, with the code that uses it, or a plain statement that nothing does |
| `03-read-paths.md` | each user-facing read: the exact query shape the code issues and the index that serves it |
| `04-drift.md` | every place where the migrations folder and production disagree |
| `05-staying-true.md` | the generator, what it needs, and how to re-run it |
| `06-appendix-explain-series.md` | the EXPLAIN series that settles why the feed reads sequentially, with its measured results |
| `07-the-view-that-costs-ten-seconds.md` | `jobs_public`: why the guest feed scans 632k rows through it, what the repo says instead, and the rewrite in three pasteable blocks |

## The numbers at capture time

- 89 tables, 3 views, 1 materialized view in schema `public`
- 227 indexes in `public`, 96 of them never scanned since the statistics counter was reset
- 75 functions, 34 triggers, 56 row-level security policies
- largest object: `jobs`, 3.8 GB and 662,496 rows

## How to tell how stale this is

Each page carries the capture timestamp in its header. Two things decay faster than the rest:

- **Scan counts.** `pg_stat_statements` was last reset at 2026-12-08 10:02:34.156692+00, so every `idx_scan` on these pages counts from
  that moment, not from the table's birth. A count of zero means "not used in this window", not "never used".
- **Sizes and row counts.** They move with ingest, which runs hourly.

Re-run `python3 scripts/db-doc/generate.py check` to diff the live catalog against the snapshot this document was
built from. It prints only what changed. If it prints nothing, the document is still accurate.

## What this document does not tell you

- It does not measure query performance. There are no `EXPLAIN ANALYZE` runs here; the read-path section names the
  index the planner chooses for each shape, which is not the same as a timing.
- It does not describe column-level statistics, bloat, or per-row data.
- The code map is built from the source tree at the commit named on each page. Code merged after that commit is
  not reflected.
