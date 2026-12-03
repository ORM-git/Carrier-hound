# Source alerts (row 82 gap): record shape and future slot

Status: **design only**. Nothing here is wired, scheduled, persisted or sent. No notifications.
Code: `scripts/analysis/alerts_sources.py` (offline). Tests: `scripts/analysis/test_alerts_sources.py`.
Fixtures: `scripts/fixtures/alerts_sources_*.json` (synthetic, not production evidence).

## What already exists (not redone)

| Merged | Covers |
| --- | --- |
| #854 `docs/proposed/row82-alert-contract.md` | Row 82 metric/event contract (spec) |
| #916 `src/lib/observability/row82AlertEvaluator.ts` | Workday freshness-lag events; apply-url collision, repost, coverage marked undefined |
| #955 `src/lib/ingestion/alertMetrics.ts` | Absolute duplicate/repost rate, freshness p95, country x category coverage |
| #979 `scripts/scraper/alert_metric_calculators.py` | Same family over fetch-stats / source-health bundles, `would_notify` flags |

This module adds only what those do not do:

| Alert type | Rule (thresholds in the config block at the top of the file) |
| --- | --- |
| `source_silent` | latest `fetched` <= `max_ratio` x median of the source's own earlier runs (absent from the latest run counts as 0). Needs >= `min_baseline_runs` earlier runs and a median >= `min_baseline_fetched`. |
| `duplicate_surge` | latest `duplicate_skipped / fetched` >= `multiplier` x the source's own baseline median rate **and** the increase >= `min_abs_increase`. Skipped below `min_fetched`. |
| `coverage_drop` | per provider: boards seen in the latest run / boards expected (inventory) < `min_coverage_ratio`. |
| `stale_but_listed` | listed jobs whose `last_seen_at` is older than `max_age_hours` at `now`, per source, >= `min_stale_jobs`. |

All thresholds are proposal values, not owner-approved.

## Clock

`now` is always passed in (`evaluate(doc, now)` / `--now`). The wall clock is never read (a test greps the
source for it). Runs that finished after `now` are ignored and listed under `skipped`.

## Alert record

```json
{
  "type": "source_silent",
  "source": "greenhouse:acme",
  "evidence": {"latest_fetched": 3, "baseline_median_fetched": 102, "baseline_runs": 5,
               "ratio": 0.0294, "absent_in_latest_run": 0},
  "threshold": {"baseline_runs": 7, "min_baseline_runs": 3, "min_baseline_fetched": 10, "max_ratio": 0.1}
}
```

* `type`: one of `source_silent`, `duplicate_surge`, `coverage_drop`, `stale_but_listed`.
* `source`: board key `provider:board` (for `coverage_drop`, the provider).
* `evidence`: numbers only, never null. An alert whose evidence would hold a non-number is refused
  (`ValueError`), so no alert exists without evidence numbers.
* `threshold`: the exact config entry used.
* `coverage_drop` also carries `missing_boards` (names, at most 20) for the reader.

Envelope: `{contractVersion: "alerts-sources-v1", status: "OFFLINE_ONLY", now, latest_run_id, runs_evaluated,
alerts: [...], skipped: [...], sent: false, wired: false}`. `skipped` lists cases that could not be judged
(no baseline, run after `now`, unverifiable `last_seen_at`) so they are visible, never silently zero.

## Input

`contractVersion: "alerts-sources-input-v1"`:

* `runs[]`: `{run_id, finished_at, sources: [{source, fetched, duplicate_skipped}]}` - the same names as the
  `per_source` columns of `scripts/scraper/ingest_report.py` `cohort_summary`, so a later adapter can map an
  ingest report directly.
* `expected_boards[]`: board inventory `provider:board`.
* `listed_jobs[]`: `{id, source, last_seen_at}` for jobs currently listed.

## Where emission would slot in later (not done)

1. **Input assembly**: after the `ingest_report aggregate` step of `python-ingest.yml` the per-cohort
   reports exist under `reports/`. A future adapter would turn the last N saved reports plus the board
   inventory into `alerts-sources-input-v1`. `listed_jobs` needs a read of currently listed jobs, which is
   a database read: owner-run only, not part of this design.
2. **Evaluation**: call `evaluate(doc, now)` with `now` = the run's `finished_at` (never the wall clock).
3. **Emission**: write the envelope as a report artifact / step summary next to the ingest report.
   Routing, severity, recipients, dedupe of repeated alerts and delivery are **out of scope** and need an
   owner decision (row 82 contract, #854).

Until those owner steps happen this module is a reader-side tool over fixtures and saved snapshots only.

## Known gaps / owner questions

* Thresholds are guesses; they need a real baseline from saved ingest reports.
* `source_silent` cannot tell a board that legitimately has zero openings from a broken fetch.
* `stale_but_listed` depends on `last_seen_at` being refreshed on every successful fetch; that has not been
  checked against the writer here.
* CI note: `ci.yml` runs `pytest scripts/scraper/` only, so `scripts/analysis/test_alerts_sources.py` is not
  collected by CI today. Run locally: `python -m pytest -q scripts/analysis/`.
