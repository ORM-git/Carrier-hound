# Freshness / status timestamps (86-list row 38): design note

Status: **design + offline evaluator only. No UI change, no wiring, no SQL.** Evaluator:
`scripts/analysis/timestamp-freshness-evaluator.ts` (requires `--now`; never reads the wall clock). Tests:
`src/lib/__tests__/timestampFreshnessEvaluator.test.ts`.

## What each field means today

| Field | Meaning | Trust |
| --- | --- | --- |
| `posted_at` | Source-stated posting date. Null when the source has none or it does not parse (#761). Some adapters supply the source's `updated_at` (`docs/ingestion/source-posting-date-repair.md`). | Source claim. Historic rows may hold an ingestion **stamp** (row 38 repair SQL, #958). |
| `first_seen_at` | When our pipeline first saw the listing. | Ours. Intended immutable. |
| `last_seen_at` | Last fetch that still returned the listing. | Ours. Drives archival (`20261106l_job_archival.sql`). |
| `created_at` / `discovered_at` | Row insert time. | Ours, but not a vacancy date. |
| `expires_at` | Source-stated close date, rarely present. | Source claim. |

## Violation classes the evaluator checks (per row, against an injected `now`)

`unparseable_timestamp`, `future_timestamp` (any field except `expires_at`), `missing_first_seen`,
`last_seen_before_first_seen`, `posted_after_first_seen` (the source claims a date after we first saw it),
`created_after_last_seen`, `suspected_stamped_posted_at` (|posted_at − first_seen_at| ≤ 5 s, the same upper-bound
heuristic as `row38_stamped_posted_at_1_diagnose.READONLY.sql`), `missing_last_seen_while_listed`,
`stale_but_listed` (active, last seen more than `staleAfterHours` ago), `expired_but_listed`.

A missing timestamp is reported, never filled from another field. A null `posted_at` is **not** a violation (#761).

Fixture corpus (`scripts/analysis/fixtures/timestamp-corpus.json`, SYNTHETIC, 14 rows, now = 2026-12-03T00:00Z,
stale after 72 h): 4 clean; unparseable 1, future 1, missing_first_seen 1, last_seen_before_first_seen 1,
posted_after_first_seen 1, created_after_last_seen 2, suspected_stamped 1, missing_last_seen_while_listed 1,
stale_but_listed 2, expired_but_listed 1. The repo has no live job rows, so no live counts are claimed.

## Recommendation: what drives the "freshness" display

1. **"Posted N ago"**: `posted_at` only, and only when it passes the checks above (parseable, not in the future,
   not after `first_seen_at`, not a suspected stamp). Otherwise show no posted date.
2. **Fallback label**: `first_seen_at`, labelled as what it is ("First seen N ago"), never as "posted".
3. **Never `created_at`** as a posting date. It is our insert time. Today `search/route.ts` and
   `recommended/route.ts` build `postedAt` / `date` from `posted_at || created_at` (and `|| first_seen_at`). For an
   undated listing that shows ingestion time as a posting date: the same honesty problem #761 fixed at ingest.
4. **"Still listed"** status: `last_seen_at` against the ingest cadence. A row that is `stale_but_listed` should not
   be shown as fresh, whatever its posting date.
5. **Sorting by recency**: same order as 1 → 2, so undated rows rank by when we saw them, with no invented date.

## Where it would slot in later (not done here)

A single pure `freshnessOf(row, now)` helper that returns `{ label: "posted" | "first_seen" | null, at, stale }`,
used by both routes' row mappers in place of the `posted_at || created_at` fallbacks, plus a client label change.
That is a UI-visible change and needs an owner decision; the evaluator can then run over an owner-provided export
(read-only SELECT of the timestamp columns) to size the impact before it ships.
