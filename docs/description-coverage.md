# Description coverage: what the 7.9% is, and why it is not a backlog

Written 23 Dec 2026, after a Pro reader was shown a live posting with no description at all. This note exists so the
question is not reopened by someone with a fresh idea about backfilling: the bare rows are, in the main, what those
boards publish, not a fetch we have not got round to.

## The measurement

Denominator: the rows that can reach a reader, which is the feed's own eligibility - `status = 'active'`,
`is_active = true`, `source_type` not `jobspy` - **777,623 rows** on 23 Dec.

"Has a body" is the page's own rule (`resolveDescription` in `src/lib/jobs/jobDescriptions.ts`): a non-empty
`jobs.description` **or** a non-empty `job_descriptions.description_text`.

The count cannot be done directly: `job_descriptions` is 735,409 rows / **2.19 GB** of bodies, and both a join and a
bare scan of it exceed the query endpoint's statement limit. Measured on a 3% `TABLESAMPLE` of `jobs`, 23,554
eligible rows:

| slice | sample | bare | share |
| --- | --- | --- | --- |
| eligible set | 23,554 | 1,851 | **7.86%** (95% CI ~7.5-8.2, ~61,000 rows) |
| all jobs, any status | 25,476 | 2,196 | 8.62% |
| carries stored `scoring_inputs` | 10,620 | ~5 | **0.05%** |
| posted in last 7 days | 1,330 | 51 | 3.83% |
| posted 8-30 days | 6,231 | 351 | 5.63% |
| posted 31-90 days | 5,843 | 384 | 6.57% |
| older than 90 days | 7,547 | 327 | 4.33% |
| no `posted_at` at all | 2,448 | 507 | 20.71% |

**Reach.** Ordered as the feed's rung orders them (`posted_at desc`), from the top of the live eligible set:

| depth | rows | bare | share |
| --- | --- | --- | --- |
| first page (top 25) | 25 | 0 | 0% |
| top 100 | 100 | 3 | 3.0% |
| top 500 | 500 | 48 | 9.6% |
| top 1,000 | 1,000 | 109 | 10.9% |

A bare row carries no stored `scoring_inputs` (only 0.05% of scored rows lack a body), so it is scored from title and
company and ranks below scored rows. That is why a first page is clean today and the bare share only appears with
depth. This is untidy, not urgent - and the number that would make it urgent, a bare row on page one, is zero.

## Where the bare rows are, and what a fetch would return

From the same sample: **oracle 857 (46%)**, careerplug 215 (11%), htmllist 155 (100% of its rows), eightfold 78 (4%),
smartrecruiters 64, softgarden 62, paylocity 60, workable 44, breezy 37, workday 35, bamboohr 27, lever 22.

Three dry runs, 23 Dec, all read-only:

- **careerplug** (`scripts/backfill-source-descriptions.ts --source=careerplug --dry`, 12 boards, 565 postings):
  **563 came back with no body at the source**, and only 4 rows needed one. A backfill recovers about 0.7% of what it
  fetches.
- **eightfold**: `Unknown source "eightfold"` - there is no backfill tool for it at all.
- **oracle** (`--source=oracle --dry`, 2 boards, 100 candidates): **81 came back with no body at the source**. Oracle's
  corpus is also `cx_`-keyed (`oracle:<host>:cx_NNNN`, 98,914 active rows with an empty `jobs.description`), which is
  `scripts/backfill-oracle-descriptions.ts`'s population, not the TS adapter's.

The tail as a whole is about 38,000 rows (oracle ~28,300, careerplug ~7,100, eightfold ~2,600) and would cost roughly
**10.5 hours of paced fetching** - `politeFetch` floors at 1 request/second per registrable domain and every Oracle
tenant shares `oraclecloud.com` - to recover a small fraction of it. Adding Oracle's ~43,780 `ShortDescriptionStr`
stubs as a second pass makes it about 142,000 requests, ~39 hours, on one domain.

**So the decision was not to buy it.** The 7.9% is not a backlog waiting on a campaign; it is what those boards
publish. The product's job is to say so, not to chase it.

## What shipped instead

- **#3302** - `embeddedjson` and `jsonapi` were parsing the posting body out of a payload they had already fetched and
  writing `description: ''`. That is the bleed, and it stops at the source.
  **Correction, 1 Jan 2027:** this was written down as shipped and was not. The commit sat on an unmerged branch, and both
  adapters went on writing `''` until row 276.
- **#3303** - the card says "No description from the source" before the tap, from the body read the route already
  does for the page's ids. Nothing is hidden, the pool query is untouched, pagination is untouched, and no column was
  added.

## What would change this conclusion

- A source that starts carrying bodies in its list payload: the adapter fix is the right response, and it is cheap.
- A board whose detail endpoint does return a body while our adapter reads a different field: that is a code fix, not
  a campaign - the check is a hand-fetch of one posting, not a backfill.
- A bare row appearing on a first page at any scale: the reach table above is the thing to re-measure, because that
  is the number that decides urgency, not the corpus share.

## Snippets, since 1 Jan 2027 (row 276)

Text under 400 characters is a snippet, not a body, and the drain used to leave it alone for good. It now asks the source
for that posting again, after every row with no text at all, and writes what comes back only when it is longer. The text
must come from the posting itself: a list snippet never replaces a list snippet. Some of these postings really are that
short. They stay on the list and cost one request a visit, out of whatever time the fire has left.

Anything else - "we should backfill the 124,309 rows" - starts from a figure that was not reproducible. The measured
number is ~61,000 eligible rows at 7.86%, and it is not a backlog.
