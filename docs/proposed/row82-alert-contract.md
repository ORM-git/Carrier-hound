# Row 82: alert metric/event contract (SPEC ONLY)

**Status: row 82 remains Partial. Spec only.** No code, helper, workflow, migration, threshold or alert delivery exists
or is proposed to be built from this file yet. Every line reference was re-read on `main` @ `b49d6a1f`, 30 Nov 2026
(previous read: `71339758` / `61cd5b6e`, 27 Nov 2026).

**Implementation status (30 Nov 2026):** an unwired offline evaluator now exists at
`src/lib/observability/row82AlertEvaluator.ts` (fixture tests only; no thresholds, delivery or activation). It treats
`cooldown_reason: "completed"` as not cooldown, because every completed Workday board gets that reason and a future
`next_eligible_at` (`workday_schedule.py:108-109`). This needs owner confirmation. Nothing below is changed by it.

**No alert can fire yet.** No metric here is qualified: thresholds are not established for any of them, including
`workday_freshness_lag` (section 5), and the collision-rate denominator is still not qualified (3.1). The only open
items are thresholds, live baselines, that denominator, and delivery (section 7). Labels: **from source (file:line)** =
read at `b49d6a1f`; **unverified** = not checked; **agent-read, unverified by keeper** = counted by Agent A from
downloaded CI artifacts (section 8), not independently checked.

The ledger goal (row 82) is an audit target. No owner message approving it as a requirement was found.

## 1. Input

- One per-run report JSON per cohort, built by `run_ingestion` (from source: the report dict is returned at
  `scripts/scraper/run_ingestion.py:785-830`) and aggregated by `ingest_report.py`.
  - from source: each cohort report is written as `reports/python-ingest-$COHORT.json`
    (`.github/workflows/python-ingest.yml:210`), summarized per cohort with `ingest_report cohort` (`:232-233`) and
    uploaded as artifact `python-ingest-<cohort>-<run_id>` (`:239`).
  - from source: the `aggregate` job (`python-ingest.yml:244`) downloads the cohort artifacts (`:255`) and runs
    `python -m scripts.scraper.ingest_report aggregate --dir reports --expect "$EXPECT"` (`:263`).
- Per-source rows are `report.sources[]`. The columns the aggregator reads are `PER_SOURCE_COLUMNS`
  (from source: `scripts/scraper/ingest_report.py:21-22`).
- No `ingest_runs` change, and no edit to `scripts/ingest.ts` or `src/lib/observability/sourceHealth.ts`.
  - from source: `scripts/ingest.ts:1129` writes `ingest_runs`, and it is not the only writer. Corrected 14 Dec 2026:
    the Python pipeline writes it too - `scripts/scraper/run_ingestion.py` opens a row in `start_ingest_run` and closes
    it in `record_ingest_run` (with `finish_ingest_run` as the fallback). Those writes were being rejected with HTTP 400
    because the start row carries a top-level `coverage` key that production `ingest_runs` does not have, which is why
    no Python row was ever seen: absence of a row is not absence of a writer.
  - #791 (opt-in per-source freshness evaluator) is now merged as `69c97d92`. Whether #557 is still open is
    **unverified** (GitHub API not reachable from this session).

## 2. Dry runs

- Dry-run marker: the top-level report field `dry_run` (from source: `run_ingestion.py:807`).
- from source: the aggregator reads it as `bool(report.get("dry_run", True))` (`ingest_report.py:53`). **An absent field
  counts as a dry run.** The contract keeps that rule.
- from source: dry run is the CLI default. `dry_run_from_args` returns true unless `--write-to-database` is passed
  (`scripts/scraper/engine.py:155-159`); a write run resolves credentials before any fetch and fails closed
  (`run_ingestion.py:301`).
  - Scheduled workflow runs use `write-production-expire` (`python-ingest.yml:108-110`).
  - Manual dispatch defaults to `dry-run` (`python-ingest.yml:33-34`).
- **Rule:** every metric on a dry-run report is `no_data`, never 0. Dry runs persist nothing, so `duplicate_skipped`
  is 0 there by construction.

## 3. Metrics

### 3.1 `apply_url_collision_rate`: UNDEFINED (no qualified denominator)

- Numerator, from source: per-source `duplicate_skipped` (`run_ingestion.py:692`) and run-level
  `duplicate_skipped_count` (`run_ingestion.py:816`).
  - It counts only apply-URL collisions at persist time: a planned insert whose URL another job already owns or this
    run already claimed (prelookup, `engine.py:789, 855`), an insert rejected with 23505 (`engine.py:607, 639`), or an
    update rejected because another row owns the URL (`engine.py:892-893`).
  - It is **not** a duplicate-job rate.
- `fetched` is **not** a denominator.
  - Per source it is the raw fetch count (`run_ingestion.py:147, 435`).
  - Run level it is `len(all_jobs)` before salary sanitizing, prevalidation, in-run dedupe and the cap
    (`run_ingestion.py:453-458`).
- **Does the report now expose a qualified attempted-write denominator? No.** Two candidates exist; neither is
  qualified.
  1. **Per-source `validated` = `len(keys) - rej`** (`run_ingestion.py:690`).
     - `keys` comes from `rep["jobs"]` (`:685`), the raw fetch list (`:148`), so it is taken **before** sanitizing,
       prevalidation, in-run dedupe and the cap (`:454-458`). It is a set, so repeated source keys collapse.
     - Rows dropped by in-run dedupe or the cap are neither rejected, nor `duplicate_skipped`, nor persisted; they are
       folded into per-source `failed` when writes were attempted (`:695`).
     - `rej` matches both prevalidation rejections (`:455`) and DB-stage rejections appended later (`:534`).
     - A failed Workday board's rows are never added to the write set (`:425`), but its `keys` still count.
  2. **Run-level `selected`** (`run_ingestion.py:809`, `selected_count` at `:459`) = rows after sanitize, prevalidate,
     in-run dedupe and cap, i.e. the writer's input. Present since #716, so not new.
     - It is not an attempted-write count: the writer's set-diff splits it into planned inserts, updates and unchanged
       rows (`engine.py:767, 781`). Unchanged rows cannot collide, and the planned insert/update counts are not in
       the report.
     - It is run-level only; there is no per-source equivalent.
     - On `persistence_failed` the writer stops part way (`engine.py:775-776`), so not every selected row was tried.
- **Write-attempt marker.** `writes_attempted` (`run_ingestion.py:505`) is still a local and not in the report JSON.
  - From source it can be inferred: on a non-dry run it is false exactly when `guard_block_reason` starts with
    `write_withheld` (`:760-766`); the `noop_deferred` override (`:778-783`) requires no failed sources, so writes
    were attempted there. This inference is agent-derived from source, not a report contract; using it is
    **unverified** by the owner.
  - `persisted_counts` being present (`:819`) only means "not a dry run". It does not prove writes were attempted.
- **apply_url_collision_rate stays UNDEFINED** until the owner picks a denominator (section 7, item 3).
- **Zero / invalid rule (for when it is defined):** a missing, null, non-numeric or 0 denominator gives `no_data`,
  never 0%. A dry-run report, a `write_withheld` run, or a `persistence_failed` run gives `no_data`.

### 3.2 `workday_freshness_lag`: Workday sources only

- Definition: `sampled_at − last_success_at`, one value per Workday source per non-dry-run report.
- **Coverage: Workday sources only.**
  - from source: `last_success_at`, `cooldown_reason` and `next_eligible_at` are set on `sources[]` only when
    `src["source_type"] == "workday"` (`run_ingestion.py:713-717`). No other writer of these keys exists in
    `run_ingestion.py` (the #902 conditional caller does not add them). Every other source has them absent/null.
  - observed: in each non-Workday report read, **33-34 non-Workday sources, 0 with `last_success_at`** (section 8).
- Exclusion: a null or unparseable `last_success_at` is excluded and counted in `excluded_sources`.
  - observed: some Workday sources also lack it (e.g. 2 of 3 had it in one run, 0 of 1 in another).
- Quantiles: callers must filter the samples **first** (finite and `>= 0`, as `evaluateSlo` does at
  `src/lib/observability/slo.ts:37`), then call `percentile(samples, p)` (`slo.ts:24-30`, nearest-rank,
  p in (0,100]).
  - from source: `percentile()` itself does not drop NaN or negative values, and throws `RangeError` for p outside
    (0,100] (`slo.ts:25`).
  - An empty sample list gives `percentile() = null`, so the status is `no_data`.
- `sampled_at`: the report's top-level `finished_at` (from source: `run_ingestion.py:789`, written once when the report
  dict is built; `started_at` is taken at `:318` and emitted at `:788`). **Never the evaluator's wall clock.** A missing
  or unparseable `finished_at` makes the report `invalid` for this metric.

### 3.3 Deferred sources (cooldown)

- Sources with a `cooldown_reason` / `next_eligible_at`, and the run-level `deferred_sources`
  (`run_ingestion.py:793`; budget-deferred boards get `next_eligible_at: None`, `:371`), are reported as deferred.
- They are excluded from failure counts and from freshness lag for that run. Workday only, for the same reason as 3.2.

### 3.4 `repost_rate`: UNDEFINED

- Nothing in the reports or schema links a repost to an earlier job. A repost under a new `source_job_id` is a new row
  (see `docs/proposed/row39_fetch_vs_new_job_research.md`, PR #853).
- No metric and no placeholder until row 39/35 define repost identity.

### 3.5 Country × occupation coverage: UNDEFINED

- It needs a country/occupation matrix and corpus counts. Neither is in the report JSON. The counts would be an
  owner-run production read.
- Not guessed here.

## 4. Status vocabulary (reused from `sourceHealth.ts`)

- from source: `"healthy" | "degraded" | "no_data" | "invalid" | "in_progress"` (`src/lib/observability/sourceHealth.ts:24`).
- `healthy`: evaluated, no threshold crossed. `degraded`: at least one threshold crossed.
- `no_data`: dry-run report, no eligible samples, or an undefined metric.
- `invalid`: a non-array or unparseable input, or a missing or invalid policy.
  - This matches today: `sourceHealth.ts:160, 169` return `invalid` for a non-array input and a bad policy.
- `not_configured` exists only in the separate per-source freshness evaluator from #791
  (`SourceFreshnessResult`, `sourceHealth.ts:354`). This contract does **not** use it: a missing policy is `invalid`.
- `in_progress`: not used by these metrics. Reports are written once per completed cohort.
- `firing` / `resolved` are **event states** (section 6), not statuses.

## 5. Thresholds: NOT ESTABLISHED

- No threshold exists for any metric here, and no merged change since the last read sets one. The caller passes a
  policy object; missing or invalid means `invalid` (section 4). There are no defaults.
- The existing failure/staleness policy is separate and not reused:
  `MAX_FAILURES_IN_WINDOW = 1`, `STALE_AFTER_HOURS = 12` by default, overridable by `SOURCE_HEALTH_STALE_HOURS`
  (from source: `scripts/check-source-health.ts:7-8`).
- The section 8 observations are context only. **They do not set thresholds.**
- Without thresholds no metric is qualified, `workday_freshness_lag` included, so **no alert can fire yet**.

## 6. Event shape (proposed; no alert-event type exists today)

```json
{ "alert_id": "<metric>:<source>:<cycle-or-date>", "metric": "workday_freshness_lag", "source": "<source id>",
  "severity": "warning" | "critical", "state": "firing" | "resolved",
  "value": <number>, "threshold": <number>, "sampled_at": "<ISO-8601>", "reason": "<text>" }
```

- `alert_id` is deterministic, so a later dedupe layer can key on it.
- No metric can produce events yet. `workday_freshness_lag` is defined but has no threshold (section 5); the others are
  undefined (3.1, 3.4, 3.5).

## 7. Open items (owner decisions, nothing to build yet)

Row 82 stays **Partial** until all four are resolved:

1. **Thresholds.** None are established for any metric.
2. **Live baselines.** Thresholds need measured data from owner-run baselines. Section 8 is a small agent-read sample,
   not a baseline.
3. **Collision-rate denominator.** Smallest decision: the owner of `run_ingestion.py` picks one of
   - (a) run-level `selected` (`run_ingestion.py:809`), accepting that it includes unchanged rows that cannot collide;
   - (b) a new report field counting planned inserts + updates actually sent to the writer (a code change, out of
     scope here).

   Either way, also confirm whether the `guard_block_reason` prefix is the write-attempt marker (3.1).
4. **Delivery.** Both options use existing channels; no recommendation to build either.
   - (a) The evaluator runs in the aggregate step and fails it. `workflow-failure-alert.yml` already opens an issue for
     "Python Job Ingestion (every 4 hours)" (from source: `.github/workflows/workflow-failure-alert.yml:5, 15`). Cost: a
     metric alert looks like a broken ingest run.
   - (b) The evaluator writes its result into the summary and does not change the exit code. A separate step or workflow
     raises the alert later. Cost: a CI-config change, out of scope now.

Recorded, not open: freshness lag is Workday-only by data (3.2). Covering other sources would need `last_success_at`
for them, which is a separate change.

## 8. Observed counts (agent-read, unverified by keeper; read 27 Nov, not re-read)

- Read: **12 report JSONs** from the **6 most recent `python-ingest.yml` runs** at that time (all `schedule`), each
  with a `non-workday` and a `workday` cohort report.
  - Runs `45458361517`, `45535361727`, `45607641666`, `45720435755`, `45810986130`, `45910126572`.
  - Created 2026-11-24 18:19 UTC to 2026-11-26 23:18 UTC.
  - Downloaded through GitHub Actions artifacts only, then deleted. No database, no production reads.
- **Dry runs:** 0 of 12 (`dry_run: false` in all). As expected for scheduled runs.
- **Sources per report:**
  - non-Workday cohort: 33-34 sources, all non-Workday;
  - Workday cohort: 1-4 sources, all Workday.
- **`last_success_at` present:**
  - non-Workday sources: 0 in every report;
  - Workday sources: 0 of 1 to 4 of 4, depending on the run.
- **Apply-URL collisions** (`duplicate_skipped_count`):
  - Workday reports: 0 in all 6;
  - non-Workday reports: 0 in the earliest run, then **472-477** in each of the other 5;
  - the largest single source: 351-352; non-zero sources per report: 6-8.
- Not interpreted and not used for thresholds. Why the earliest run shows 0 is **unverified**.
- Key-list check: one more download of run `45910126572`'s non-Workday report (2026-11-26 23:18 UTC), deleted after
  reading. Its top-level keys include `started_at`, `finished_at` and `guard_block_reason` (null in that run).
- All six runs predate #866, #873, #875, #881 and #902 (merged 27-30 Nov), which changed `run_ingestion.py`. Reports
  from after those merges were **not** read for this update.
