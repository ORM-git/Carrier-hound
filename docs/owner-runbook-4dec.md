# Owner runbook: agent PRs of 3–4 Dec (#1143–#1154, #1156, #1158)

Base main for every check below: `533edbbe`. On that base, all 13 PRs are draft and MERGEABLE. This document changes no PR, turns on no flag, and runs no SQL.

Rule for every row in the table:
- Flags are strict `"true"` and default OFF. Rollback for a flag is to unset it.
- Docs- and test-only PRs roll back with a revert commit.
- Each verify file is `docs/verify/<id>.md`.

## 1. Per PR

| PR | Rows | Flag (default) | SQL file, order | Deploy? | Check afterwards | Expected | Rollback |
|---|---|---|---|---|---|---|---|
| #1156 | 44, 47, 86, 9, 11 | none | none | no (script only) | `node docs/verify/post-deploy.check.mjs` after every deploy | `24 PASS, 0 FAIL, 5 SKIPPED`, exit 0; then the manual M1–M5 | revert |
| #1147 | 63, 64, 69, 70 | none | `docs/proposed/row63_64_search_explain_pack.READONLY.sql` (read-only, any time) | no | `node scripts/check-search-explain.mjs <saved.txt>`; `node docs/verify/row69-70.check.mjs` | each query PASS; no repeated or skipped id across pages | revert |
| #1151 | 75 | none | `docs/proposed/row75_score_distribution.READONLY.sql` (read-only) | no | first run `npx tsx scripts/score-distribution-check.ts --sample <s.json> --save-baseline <base.json>`; later runs `--baseline <base.json>` with the tolerances in `row75.md` | first run saves the baseline; later runs PASS within the tolerances | revert |
| #1153 | 13 | none (CI report only) | `docs/proposed/row13_country_live_counts.READONLY.sql` (read-only) | no | CI test `countryOptionsCoverage`; `npx tsx scripts/check-country-options.ts` after the owner SELECT in `row13.md` | CI green; only the known gaps in `scripts/fixtures/country-options-known-gaps.json` | revert |
| #1149 | 25 | `RAW_SOURCE_SNAPSHOTS_ENABLED` (OFF), `RAW_SOURCE_SNAPSHOT_MAX_BYTES` | existing `supabase/migrations/20261130a_raw_source_snapshots.sql` (in main, **not applied**); apply before the flag | scraper env only (no web deploy) | SELECTs A–E in `row25.md` after one bounded run | rows ≥ 1; hash mismatches, dupes, URL leaks and out-of-bounds rows = 0 | unset the flag; 20261130a's own rollback |
| #1144 | 12, 43 | `NEXT_PUBLIC_SCORE_REVISION_CHECK_ENABLED` (OFF, **build-time**) | none | yes (rebuild to toggle) | `node docs/verify/row12-43.check.mjs` | card and detail show the same score and label; a stale revision is flagged | unset the flag and rebuild |
| #1158 | 66 | `SEARCH_RETRIEVER_UNION_ENABLED` (OFF) | `docs/proposed/row66_fallback_explain.READONLY.sql` (read-only; run **before** the flag) | yes | `node scripts/check-row66-explain.mjs <plan.txt>`; steps in `row66.md` | PASS (no Seq Scan on jobs, Limit present); no repeated ids; filters bypass the union | unset the flag |
| #1148 | 37, 38, 39 | `NEW_TODAY_FIRST_SEEN_ENABLED` (OFF) | none | yes | `node docs/verify/row37-38-39.check.mjs` | `/api/stats` gains `newToday` (or `not_available`); `jobsToday` unchanged | unset the flag |
| #1154 | 45 | `ROUTE_BUDGET_SPANS_ENABLED` (OFF) | none | yes | logs show `ROUTE_BUDGET_EXCEEDED` only over budget (`row45.md`) | responses unchanged; log lines only | unset the flag |
| #1143 | 84 | `SUPPLEMENTAL_JOB_FIELDS_ENABLED` (OFF) | none (derived at read time) | yes | `node docs/verify/row84.check.mjs` | Pro detail has the stated fields, otherwise null with a reason | unset the flag |
| #1150 | 29 | `WORK_AUTH_REQUIREMENTS_ENABLED` (OFF) | `docs/proposed/executable/20261204e_job_work_authorization_requirements.sql` | yes | `node docs/verify/row29.check.mjs`; the verification SELECT in the SQL file | 1 column `jsonb`; Pro detail shows stated requirements only | unset the flag; `DROP COLUMN` (rollback in the file) |
| TBD | 9 Dec locked-filter unlock | `PREFERENCE_EXCLUSIONS_ENABLED` (OFF, strict `"true"`) | `docs/proposed/executable/20261209a_preference_exclusions.sql` (owner-run **before** the flag; one jsonb column). The clearance/citizen filters also read `jobs.work_authorization_requirements` from `20261204e_job_work_authorization_requirements.sql` (owner-run; if not applied they degrade to no-ops, never an error; title/staffing do not depend on it). PRE-CHECK for 20261204e: `SELECT attname FROM pg_attribute WHERE attrelid='public.jobs'::regclass AND attname='work_authorization_requirements';` (1 row = applied) | yes | save each exclusion in the sheet, confirm the request params, confirm unknown/unclear jobs stay listed | excluded jobs disappear only on stated/clear matches; flag off = params ignored, feed identical | unset the flag; column drop only after code stops reading it |
| #1152 | 73 | `SHARED_RESPONSE_CACHE_ENABLED` (OFF); also needs `RANKING_POOL_VERSION` and Upstash | none | yes | `node docs/verify/row73.check.mjs` | guest repeat hits the cache; signed-in always bypasses | unset the flag |
| (this PR) | stats | `STATS_SHARED_CACHE_ENABLED` (OFF); needs Upstash | none | yes | `curl -sI https://careermonke.com/api/stats` twice: second reply carries `x-cm-shared-cache: hit` | same bodies; counts up to 45 s old | unset the flag |
| (this PR) | load | `SEARCH_SKIP_VERIFIED_FIRST_ENABLED` (**ON**) | none | yes | job type or work model filter, cold: first page answers in about the date-order time (2-3 s), not 15 s | same rows in the window, verified first inside it | unset the flag |

> **Corrected 26 Dec 2026: the flag is ON in production.** This line said OFF, and a reviewer's NO-GO on a correct patch rested on it. Established by reading the response itself, not a document: `skipverified;dur=0;desc="on"` on two live pill-only reads against build `efca9561` / buildId `4ec9fb040c2c`, beside `db;dur=1033-1502;desc="reads 1 page-1-keyset"`. The mark exists because this question could not be answered from outside - it now can, on any response. A document that says OFF is a claim; the header is the reading.
| (this PR) | load | `SEARCH_ID_FIRST_PAGE_ENABLED` (OFF) | none | yes | guest/search combo 4 (country IN + full-time + remote), cold: first page answers instead of a 503 at ~31 s; pass 1 in EXPLAIN is an index-only scan | same rows, order, cursor and count; two queries instead of one | unset the flag |
| (this PR) | load | `RECOMMENDED_GUEST_SHARED_CACHE_ENABLED` (OFF); needs `RANKING_POOL_VERSION` and Upstash | none | yes | `curl -sI "https://careermonke.com/api/jobs/recommended?pageSize=25"` twice: the second reply carries `x-cm-shared-cache: hit` | same guest bodies, up to 120 s old; a hit skips the per-IP rate limit | unset the flag |
| #1146 | 24, 15 | `OCCUPATION_CLASSIFIER_ENABLED` (OFF) | `docs/proposed/executable/20261204f_job_occupation_columns.sql` (the `CREATE INDEX CONCURRENTLY` runs **alone**) | yes | `node docs/verify/row24-15.check.mjs`; the verification SELECT in the SQL file | 4 columns; after one ingest with the flag on, classified > 0 | unset the flag; rollback in the file |

## 2. Shared files and dependencies

| File | PRs touching it | Effect |
|---|---|---|
| `src/lib/flags/flags.ts` | #1143, #1146, #1148, #1150, #1152, #1154 at lines 50–55; #1144 at ~34; #1158 at ~44 | The six at lines 50–55 insert at the same spot. After the first lands, each of the others shows a conflict until rebased. |
| `src/app/api/jobs/search/route.ts` | #1146 (hunk ~970), #1152 (~969, ~980), #1158 (34, 844) | #1146 and #1152 overlap: the second to land needs a rebase. #1158 overlaps neither. |
| `src/lib/jobs/service.ts` | #1143, #1144, #1150 | Different functions. Git may still conflict on nearby lines, so rebase if GitHub says so. |
| `src/app/api/jobs/pro/route.ts` | #1143, #1150, #1154 | Same. |
| `scripts/ingest.ts` | #1146, #1150 | Same. |
| `docs/client-schema-validation.md` | #1148 only | The new `src/lib/api/*.ts` row is already in the PR. |

- **Rebases.** The agent does every rebase on its own branches, without changing behaviour, and reports the new head and tree SHA. The owner never needs to resolve these conflicts.
- **Schema dump.** No PR adds a file under `supabase/migrations/`, so none needs `supabase/schema.generated.sql` regenerated now. If the owner moves 20261204e or 20261204f into `supabase/migrations/`, run `npx tsx scripts/generate-schema-dump.ts` in that same commit; otherwise the freshness check fails.
- **Other open PRs on the search route.** #637, #639, #698, #715, #770, #796, #805, #806, #810, #813, #816, #845, #846, #847 and #850 also touch it. Their hunks do not overlap #1158's.

## 3. Safe merge order

1. **No shared runtime files, any order:** #1156, #1147, #1151, #1153, #1149.
2. **No overlap with the others' hunks:** #1144, then #1158.
3. **The lines 50–55 group in flags.ts, one at a time.** After each merge, the agent rebases whichever of the rest GitHub marks as conflicting:
   - #1148
   - #1154
   - #1143
   - #1150 (after #1143: shares `service.ts` and `pro/route.ts`)
   - #1152
   - #1146 (last: shares the search route with #1152 and `ingest.ts` with #1150)

No PR depends on another PR's code. The order above only keeps the number of rebases low.

## 4. Flags that stay OFF until the owner decides

| Flag | PR | Waiting on |
|---|---|---|
| `SUPPLEMENTAL_JOB_FIELDS_ENABLED` | #1143 | the open stored-column question on #1143 |
| `NEXT_PUBLIC_SCORE_REVISION_CHECK_ENABLED`, `NEXT_PUBLIC_PANEL_SERVER_SCORE_ENABLED` | #1144 | answered 4 Dec: panel uses the server score (flag), labels kept |
| `OCCUPATION_CLASSIFIER_ENABLED` | #1146 | the open category questions on #1146; 20261204f applied first |
| `NEW_TODAY_FIRST_SEEN_ENABLED` | #1148 | the open first_seen re-count question on #1148 |
| `RAW_SOURCE_SNAPSHOTS_ENABLED` | #1149 | 20261130a applied first (raw-body policy is decided: byte for byte, URLs redacted) |
| `WORK_AUTH_REQUIREMENTS_ENABLED` | #1150 | the open stated_no filter question on #1150; 20261204e applied first |
| `SHARED_RESPONSE_CACHE_ENABLED` | #1152 | the open data-version and signed-in caching question on #1152 |
| `ROUTE_BUDGET_SPANS_ENABLED` | #1154 | the open budgets question on #1154 |
| `SEARCH_RETRIEVER_UNION_ENABLED` | #1158 | the read-only EXPLAIN in section 5 passing on production |

Never turn a flag on before its PR is merged and deployed.

## 5. SQL the owner has not yet run

**Schema changes, in this order and only after the PR's merge:**
1. `supabase/migrations/20261130a_raw_source_snapshots.sql` (#1149; already in main, not applied).
2. `docs/proposed/executable/20261204e_job_work_authorization_requirements.sql` (#1150).
3. `docs/proposed/executable/20261204f_job_occupation_columns.sql` (#1146). Run the `CREATE INDEX CONCURRENTLY` statement on its own, outside a transaction.

For each: run the preflight first, then the statement, then the verification SELECT, then `node scripts/record-migration.cjs <name>`. The rollback is at the end of each file.

**Read-only, any time, changes nothing:**
- `docs/proposed/row63_64_search_explain_pack.READONLY.sql` (#1147)
- `docs/proposed/row66_fallback_explain.READONLY.sql` (#1158)
- `docs/proposed/row75_score_distribution.READONLY.sql` (#1151)
- `docs/proposed/row13_country_live_counts.READONLY.sql` (#1153)
- the SELECT-only checks in `docs/verify/row25.md` (after 20261130a and one run)

**Known difference (kept by owner, 4 Dec):** `/api/jobs/recommended` falls back to raw onboarding answers when `displayAnswers` is null, so a recommended card can show a score where search and Pro detail show none for the same job.
