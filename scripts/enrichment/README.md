# Job enrichment, first slice (free tier)

Reads a job description, asks gpt-oss-20b for salary, years of experience and
seniority, keeps only values that carry a verbatim quote from the posting, and
fills the empty columns on `jobs`. Zero spend: the worker stops at a daily
request cap it counts itself, across runs.

## Where it runs

As a step inside the workflow that already has the Supabase service key and a Groq
key: `.github/workflows/enrich-jobs.yml`. `python-ingest.yml` has the Supabase
secrets but **no** Groq key, so it is not the host without adding one.

The replacement workflow file ships next to this README (`enrich-jobs.yml`). It
keeps the existing manual dry-run tool and adds the scheduled worker, with two
triggers in one concurrency group:

- `schedule` (`40 */4 * * *`, six times a day) runs only the worker;
- `workflow_dispatch` runs only the Node dry-run tool, unless `worker=true` is
  passed as well.

The Node step is gated with `if: github.event_name == 'workflow_dispatch'`, and
`scripts/enrich-jobs.mjs` has no schedule of its own, so the two can never spend
the same allowance at the same time. The shared concurrency group serialises any
manual run against a scheduled one.

No new secret, no new workflow, no database driver: it uses PostgREST with the
service role key and the Python standard library.

**Why this worker and not the Node script.** `scripts/enrich-jobs.mjs` already
does extraction with an evidence check, a key ring and a JSONL ledger. Its three
gaps against the free tier are: the ledger is a file in `/tmp` (lost between
runs), rows are read in `id` order (no missing-field priority, no freshness
window), and there is no cap shared across runs, so each run in a day could spend
the whole daily allowance. This worker adds those three, and the Node script
stays as the manual dry-run tool.

## What to expect in week one

950 jobs a day against roughly 30,800 enrichable rows arriving daily. The queue
does not drain, and it is not supposed to; the pass keeps the newest postings
covered and reaches the archive only when a day has room.

The number that moves is the fill rate on processed rows (the last query below):
of the rows this worker actually read, what share produced a salary, a seniority
level, years of experience. Expect roughly 40-60% for salary and more for years
and seniority, because a posting that states nothing yields nothing.

The global empty-field percentages are the wrong thing to watch. Filling 950 rows
a day against 667,552 active jobs moves those by about one point every two to
three weeks, so a flat-looking percentage in week one is the plan working, not the
pass failing.

## Files

- `migrations/20261212a_job_enrichment.sql` - bookkeeping table, run log, queue view
- `worker.py` - the pass itself

## What it does per row

1. Picks the next row from `job_enrichment_queue`: newest first inside each tier,
   tier = how many of salary / years / seniority are missing. Fresh rows (first
   seen in the last `ENRICH_FRESH_DAYS` days) are used first; older rows only when
   no fresh row is left.
2. Sends the stripped description with `reasoning_effort: low` and a JSON schema.
3. Validates: JSON shape, numeric ranges, `min <= max`, salary must carry both a
   period and a currency, and every accepted value must have a quote that appears
   verbatim in the posting. Anything else is dropped and recorded in `rejected`.
4. Writes `job_enrichment`, then patches `jobs` - one patch per field group, each
   filtered on the column still being empty, so existing values always win.

## Idempotency

`job_enrichment` holds one row per job (`field_group = 'job_core'`):
`body_hash` (sha256 of the exact text sent), `prompt_version`, `status`,
`attempts`, `last_error`, `output`, `evidence`, `rejected`, `tokens_in/out`,
`cost_usd`.

A row counts as done only when `status = 'ok'` and `body_hash` matches the current
text. A restart asks for everything else, so a crash costs only the rows in
flight. Three failures park a row so one bad posting cannot eat the cap.

Bumping the prompt is a deliberate re-run:

```sql
update public.job_enrichment set status = 'pending', prompt_version = 'job-core-v2'
where field_group = 'job_core';
```

## Caps and stop conditions

`ENRICH_DAILY_CAP` (default 950, below the account's 1,000) is counted from
`enrichment_runs.requests_used` for the UTC day, before any call. The run stops,
and logs the reason, on: `daily_cap`, `max_runtime`, `rate_limited`,
`auth_or_payment_error`, `error_burst`, `no_rows`.

## If Groq changes the limits under us

The worker reads the limits from the account, not from a constant, in the only
ways that matter:

- **Daily requests fall** (say 1,000 becomes 250): the cap is configuration, not
  code. Set `ENRICH_DAILY_CAP` to the new number and the run does the smaller
  amount. Until it is changed, the run does not discover the new limit by
  hammering: the first 429 pauses the run for the `retry-after` interval, and a
  second 429 in the same run stops it with `stop=rate_limited`. The next scheduled
  run resumes tomorrow, and the daily counter keeps the total under the cap.
- **Per-minute tokens fall** (say 8,000 becomes 4,000): set `ENRICH_TPM`; the
  pacer then sleeps longer between calls. Until it is changed, the same 429 rule
  applies - one pause, then stop.
- **The model is retired or repriced:** the run stops on `auth_or_payment_error`
  for a 403/404 and on nothing at all for a price change, because a price change
  only matters to the `cost_usd` figure, which is computed from tokens and the two
  constants at the top of the file. Update `MODEL` or the two prices; no data is
  lost either way, because every unfinished row stays in the queue.
- **The key is restricted or revoked:** 401/403 stops the run immediately with
  `stop=auth_or_payment_error`, before any retry. It does not fall back to the
  other key on its own.

In every one of those cases the outcome is the same shape: the run stops, the
stop reason is in `enrichment_runs.stop_reason`, the rows already done are kept,
and nothing is retried into a paid tier. The worst case is a day with fewer rows
enriched, never an unexpected bill or a hammered key.

## Reading the numbers

```sql
select started_at::date, sum(requests_used) req, sum(rows_ok) ok, sum(rows_failed) failed,
       sum(cost_usd) usd, max(stop_reason) stop
from public.enrichment_runs group by 1 order by 1 desc;

select status, count(*) from public.job_enrichment group by 1;

-- fill rate on the rows actually processed: the metric that matters
select count(*) processed,
       round(100.0 * count(*) filter (where output ? 'salary_min') / count(*), 1) pct_salary,
       round(100.0 * count(*) filter (where output ? 'years_min') / count(*), 1) pct_years,
       round(100.0 * count(*) filter (where output ? 'seniority') / count(*), 1) pct_seniority
from public.job_enrichment where status = 'ok';
```

## Deliberately not in slice 1

- the `skills` array and `skill_requirements` (the rules own that JSON)
- annual salary normalisation (`salary_annual_*`)
- work model (already 100% filled by the rules)
- descriptions with no stored body: the queue skips them, it does not fetch them
