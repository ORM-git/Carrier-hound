# Board config

`companies-scheduled.json` is the wired board list the ingest reads. It is JSON, so it cannot carry comments -
this file carries the two things somebody adding a board needs to know.

## Add boards in waves, not one big insert

A fire covers one shard, and a board's shard is **its position in this file** modulo the shard count
(`scripts/ingest.ts`, `sources.filter((_, idx) => idx % TOTAL_SHARDS === SHARD_INDEX)`). So inserting a board
shifts every later board's index by one and moves it into a different shard.

That is churn, not starvation: every shard is still visited once per rotation, and a board cut by a run's deadline
is first in line at its next visit. But a thousand-line insert reshuffles the rotation for everything after it, and
the next two days of coverage become unreadable - boards appear "missed" because their shard moved, not because
anything failed. Add boards in waves, and read the coverage numbers after each wave rather than during it.

## A board's name becomes a company

The `name` here is what the ingest stores as the company name (`getOrCreateCompany`), and the company is resolved
by slug: first the raw `target`, then the slug derived from `name`. Two consequences:

- Renaming a company means editing this file, not just the database row, or the next fire writes the old name back.
- Merging two boards of one employer means deleting the board's company row *and* naming the board after the
  employer, or the row is re-created on the next fire.

A name that is a board, a tenant or a placeholder rather than an employer ("Coupang Internal", "DO NOT USE
Default", "Stealth Startup") is caught by `src/lib/companies/unnamedEmployer.ts`. Do not add a domain check to that
rule: 14,834 companies have no domain, and the rule is the name pattern and nothing else.
