# Spec: content-diff writes in the TS ingest, and an alarm for workflows that stop firing

Status: proposal. Not built. Both parts need the owner's yes.

## Why, in two measurements

The scheduled ingest is the TypeScript engine (`ingest.yml` runs `npx tsx scripts/ingest.ts`) and it writes to
`public.jobs` through PostgREST. On the 12 Dec 04:17Z fire (run 48929928832, shard 0) it fetched 15,023 jobs,
wrote 14,992, and reported **217 new against 14,775 updated**. Every existing row it saw was rewritten.

The fingerprint fix for this (#1763, "the content fingerprint could never say unchanged") landed in
`scripts/scraper/engine.py`, which is the python engine, run by `python-ingest.yml`, which is disabled. So the
fix is in an engine the schedule does not run, and the TS writer has no fingerprint at all: `findExistingJobs`
looks up which rows exist and `updateExistingJobs` updates every one of them.

Second: no workflow in this repo has had a `schedule`-event run since 11 Dec 11:28:33Z. Six cron workflows are
`active` and none of them fired for seventeen hours. The existing "Cron Failure Visibility Alert" could not see
it, because it triggers on `workflow_run`: a run that never happens emits no event, so the alert is silent by
construction.

---

# Part 1 - content-diff writes in scripts/ingest.ts

This part is the database agent's design, read against the code and extended where the code disagrees with the
sketch. The target it picked is the right one and the reason is tuple class, not bytes.

## The mechanism, anchored to the code

`loadKnownJobsForSource` (scripts/ingest.ts:932) already reads stored rows per source for detail reuse:
`source_job_id, description, salary_min, salary_max, currency, salary_period, salary_text`, filtered to
`last_seen_at >= now - KNOWN_JOB_REUSE_HOURS` (24 hours) and capped at 2,000 rows. The change is:

1. **Widen that select** to every column the writer writes, plus `is_active` and `status`.
2. **Compare in memory** against the fetched row, using one projection function on both sides.
3. **Write only what differs.** For a row that already matches: `last_seen_at` alone. For a row that differs:
   the changed columns plus `last_seen_at`. `updateExistingJobs` (line ~1119) is where this lands; the
   `job_descriptions` upsert at line ~1152 stays as it is, because a description is either refetched or reused.
4. **Count it**: `skipped_unchanged`, `changed_columns` (first N per source), `diff_fallback`, per source and in
   total, written into `per_source_counts` so the numbers are readable from `ingest_runs` and not only the log.

## Why this is the right target: tuple class, not bytes

`jobs` carries 41 indexes and **none includes `last_seen_at`**, so an update that changes only `last_seen_at` is
HOT-eligible: the new tuple version can go on the same page and no index needs touching. Today every update
spreads the whole payload, so it writes `is_active` and `status` as well (both always set at line ~1126), and any
indexed column in the payload forces index maintenance. Current HOT rate: **4.06%**. That is the number to watch
afterwards, not the row count.

## Two things the report must not get wrong

1. **The number of rows written per run does not fall.** Every seen row still needs `last_seen_at` bumped,
   because retention and expiry read it - and an unchanged row whose `last_seen_at` stops moving is a live job
   the 7-day unseen rule will expire. That is the failure we spent 12 Dec removing from the cleanup path. What
   falls is index maintenance and tuple churn, not row writes. Any report that claims fewer rows written is
   wrong.
2. **Coverage is partial by construction.** The prefetch is per source, 24 hours deep and capped at 2,000 rows,
   and only adapters that declare `preloadsKnownJobs` get it at all. A row outside that window, or a source with
   more than 2,000 live rows, has no prefetched counterpart, so it takes today's full update. The report must
   state the covered share per fire (`compared / written`) rather than imply the whole run was diffed. If the
   covered share turns out to be small for the big sources, the honest next step is a second, id-only prefetch
   for the uncovered remainder - a decision for after the report-only fire, not a thing to guess now.

## The projection: strict, and it writes on any doubt

The stored value does not come back in the shape it was sent: `posted_at` is a timestamptz string in UTC while
the source sends its own offset, numerics come back as numeric strings, and text arrays come back as arrays.
The safe rule is **write on any doubt**, so the failure mode is a redundant write rather than a stale row:

- timestamps: parsed, then compared as instants (UTC ISO-8601 with milliseconds). An unparsable value counts as
  `unparsable_posted_at` and forces a write. The existing `normalizeDate` guard at line ~1114 already refuses to
  let an unknown source date erase a known one; the comparison must not undo that.
- numerics: parsed to numbers; a value that does not parse forces a write.
- text arrays: compared as sets after trim and dedupe; any non-array shape forces a write.
- strings: trimmed and whitespace-collapsed for comparison only - the written value stays the source's value.
- any field present on one side and absent on the other forces a write.

`is_active` and `status` are the exception in the other direction: they are currently written as `true` /
`'active'` on every update regardless of what they were. If the stored row already has those values, omitting
them is what makes the write HOT-eligible. Omitting them when they differ would be a bug, so they are compared
like everything else.

## Failure semantics

The diff fails open to today's behaviour: any error while comparing falls back to the full update for that row
and increments `diff_fallback`. An empty change set with differing fingerprints is a projection bug: count
`fingerprint_anomaly`, log the row id and both fingerprints, and write the row.

## The risk, plainly

This is the write path every ingest depends on. A comparison that wrongly says "equal" stops updates silently:
runs stay green, the feed keeps serving, and the corpus quietly stops changing. So the rollout needs all four:

1. **Report-only first**: one full fire computing and logging `skipped_unchanged` / `changed_columns` while still
   writing everything. The number is known before it is acted on.
2. **One source, then one shard, then all twelve.**
3. **A canary**: a source at 100% unchanged for N consecutive fires alarms. N needs a week of report-only data
   before it can be set honestly.
4. **A rollback that is one variable**, defaulting off, so turning it off restores today's behaviour without a
   revert.

## Acceptance

- One report-only fire where `compared + uncovered = written` adds up for every source, and for a sample of rows
  the logged `changed_columns` matches the fields that actually differ.
- One fire with the diff on: `last_seen_at` still moves for unchanged rows (checked in SQL, not from the log),
  and the HOT rate is reported before and after from `pg_stat_user_tables`.
- A test that a row whose only difference is `posted_at` written with a different offset counts as **unchanged** -
  the #1763 case, asserted in the TS path.
- A test that a row whose only difference is the title counts as changed with `changed_columns = [title]`.
- A test that a row with an unparsable numeric or timestamp forces a write rather than being skipped.

## On the day's estimate

A day is optimistic, and here is the specific reason rather than a general hedge: the estimate covers widening
the prefetch and adding the comparison, but the acceptance above adds report-only mode, a HOT-rate measurement
before and after, and the uncovered-remainder accounting - and the last of those may turn into a second prefetch
once the report-only fire shows how little of the run is covered for the big sources. My read is 1.5 to 2 days
including tests, with the report-only fire as the checkpoint that decides whether the second prefetch is needed.

# Part 2 - an alarm for workflows that stop firing

## What the existing alert cannot do

"Cron Failure Visibility Alert" reacts to `workflow_run`. A run that never happens produces no event, so the one
failure mode that took every cron in this repo down for seventeen hours is invisible to it.

## What has to exist

Something outside GitHub's scheduler that asks, on a clock of its own: *when did workflow X last fire, and is
that too long ago?* It has to run somewhere that is not itself a GitHub cron, or it inherits the same blind spot.

Options, with the honest weakness of each:

- **Cloudflare worker on a cron trigger** (the pattern `ingest-ts-trigger` and `ingest-watchdog` already use).
  Independent of GitHub's scheduler. Weakness: if the worker's own cron stops, silence again.
- **Supabase `pg_cron`**. Runs inside the database. Weakness: same single-cron shape, and it needs a way out to
  send the alert.
- **An external dead-man's switch** (healthchecks.io or equivalent): each workflow pings on success, the monitor
  alarms when pings stop arriving. Weakness: a new external dependency and a secret.
- **A second independent check that watches the first**: the only shape that survives one of them dying.

Recommended: the dead-man's switch as the primary, because the alarm then lives outside every system it watches,
with a Cloudflare worker as the secondary that checks the monitor itself. Two failures are then needed for
silence, rather than one.

## What it must check

For each workflow expected to be running:

1. **Last successful run**, not last run. A workflow that runs every two hours and fails every time is alive and
   broken, which is a different alarm.
2. **Threshold: 2x the cadence**, not 1x. A 2-hourly fire alarms after 4 hours, which would have spoken at about
   15:30Z on 11 Dec instead of the 04:29Z discovery seventeen hours later.
3. **A registry with intent**: which workflows are expected to be enabled, and which are disabled on purpose.
   Today that list is `ingest-cleanup-cron` and `python-ingest`, both deliberate. Without it the alarm fires on
   every intentional disable until people stop reading it, which is how a good alarm dies.
4. **Three distinct states in the alert text**: never ran / ran and failed / has not run since T. Collapsing them
   into "unhealthy" is what makes an operator open the dashboard to find out what the alarm meant.

## Acceptance

- Killing a test workflow's schedule for longer than 2x its cadence produces exactly one alert, naming the
  workflow, its cadence, the last successful run and the three states above.
- Disabling a workflow in the registry produces no alert.
- The alarm itself stops: the secondary check reports the primary as silent within 2x its own cadence.
