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

## What it does

For each fetched row that matches an existing row:

1. Build a **content fingerprint** from a canonical projection of the comparable fields.
2. Compare it with the fingerprint of the existing row, computed by the *same function* on both sides, so the
   two cannot drift.
3. If equal: no content write. If different: write **only the columns that differ**, plus the freshness column.
4. Count it: `skipped_unchanged` when equal, `changed_columns` when not, per source and in total.

## The projection, and the bug it has to avoid

`posted_at` is the field that made #1763 necessary: the source sends its own offset and Postgres returns UTC, so
a string comparison never matches and every row looks changed. The projection therefore **normalises before it
compares**:

- timestamps: parsed, then emitted as UTC ISO-8601 with milliseconds (`new Date(v).toISOString()`); an
  unparsable value becomes `null` and increments `unparsable_posted_at` rather than silently hashing the raw text
- strings: trimmed, internal whitespace collapsed, empty string normalised to `null`
- numbers: salary bounds as integers, `null` preserved as `null`
- arrays (skills, locations): sorted, deduplicated, then joined with a separator that cannot appear in a value

A fingerprint over raw values would reproduce #1763 in a second place. This is the one line of the design that
must not be simplified.

## The freshness column, which is where this can go badly wrong

`last_seen_at` is not a content field: an unchanged row still needs it written, or the 7-day unseen rule will
eventually expire a job that is still live on the employer's board. That is the exact failure mode we spent 12
Dec removing from the cleanup path, and it must not be reintroduced here.

So `skipped_unchanged` means **no content write**, not "no write at all". Three options:

- (a) skip entirely. Rejected: it makes live jobs look unseen.
- (b) **one batched touch per batch** (recommended): `UPDATE jobs SET last_seen_at = now() WHERE id IN (...)` for
  all unchanged rows of a batch. One statement per ~200 rows instead of 200 statements, and it stays cheap.
- (c) per-row touch. Correct, and no better than what happens today.

`last_seen_at` is not in any index on `jobs` (42 indexes live, none contains it), so a `last_seen_at`-only update
can be a HOT update and does not pay index maintenance. A write that touches an indexed column (`is_active`,
`source`, `posted_at`) cannot be HOT; that is the cost of a real content change and is unavoidable.

## Partial difference

A row whose title changed and nothing else should write the title, not the row. `changed_columns` names the
columns in the log for one batch per fire, and the count per source, so a projection that is too aggressive
(writing everything) or too lazy (writing nothing) is visible rather than inferred.

If the diff computes an empty change set but the fingerprints differ, that is a bug in the projection: count it
as `fingerprint_anomaly`, log the row id and the two fingerprints, and fall back to the full update for that row.
A row is never written with an empty payload.

## Failure semantics

The diff path fails **open to today's behaviour**: any error in fingerprinting or comparing falls back to the
existing full update for that row and increments `diff_fallback`. The corpus must not stop updating because a
comparison threw.

## What it costs

- The existing-row lookup already happens (`findExistingJobs`), one request per batch. Widening its `select`
  from `id` to ~12 columns is bytes, not requests: roughly 1-2 MB per 15,000-row fire.
- Hashing 15,000 small objects per fire is negligible next to the fetches.
- The batched `last_seen_at` touch adds one statement per batch.
- What it saves: up to 14,775 row updates per fire, each of which today pays a full row write plus index
  maintenance for every indexed column the payload carries.

## The risk, plainly

This is the write path every ingest depends on. A fingerprint that is wrong in the "equal" direction stops
updates **silently**: runs stay green, the feed keeps serving, and the corpus quietly stops changing. That is
worse than a loud failure, so the rollout needs all four of these:

1. **Report-only mode first**: compute and log `skipped_unchanged` / `changed_columns` for one full fire while
   still writing everything. The number is then known before it is acted on.
2. **One source first**, then one shard, then all twelve.
3. **A canary assertion**: if a source reports 100% unchanged for N consecutive fires, alarm. Sources do have
   quiet days, so the threshold is per-source and needs a week of report-only data to set honestly.
4. **A rollback that is one variable**: the diff path is behind a switch that defaults off, so turning it off
   restores today's behaviour without a revert.

## Acceptance

- One fire in report-only mode where `skipped_unchanged + changed > 0` for every source that returned jobs, and
  the logged `changed_columns` for a sample of rows matches the fields that actually differ.
- One fire with the diff on, where `last_seen_at` for unchanged rows still moves (checked directly in SQL, not
  from the log).
- A test that a row whose only difference is `posted_at` written with a different offset is counted **unchanged**
  - the #1763 case, asserted in the TS path.
- A test that a row whose only difference is the title is counted changed, with `changed_columns = [title]`.

---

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
