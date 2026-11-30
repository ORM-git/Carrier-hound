# Scraper activation preflight (proposal, nothing activated)

Status: **proposal / audit only.** This covers checklist rows 02, 13, 46, 51, 53, 76, 81 and 82 after the offline
stack #883 → #933 → #937 → #939. It uses repository files and supplied fixtures only. While preparing it, nobody ran
a production query, a live fetch, a scrape, an ingestion run, a registry write, a workflow or variable change, a
deployment, an alert send or a merge. Nothing here is a legal or redistribution conclusion.

Checker: `scripts/scraper/activation_preflight.py` (`scraper-activation-preflight-v1`), with tests in
`scripts/scraper/test_activation_preflight.py`. It is pure and offline and does not import the stack. Run it with:

```
python -m scripts.scraper.activation_preflight --summary   # row 51 audit for this checkout
```

**No gate result is an activation.** `gate_status()` returns `blocked` until the owner records an approval for that
exact gate. Even then it returns only `approved_for_owner_execution` and `performed_here: false`. None of these ever
counts as approval: URL patterns, fixture counts, mentions in docs, or passing offline tests (see the negative-control
test).

---

## 1. Row 51: source-policy execution audit

**Scope** (`SCAN_SCOPE`): `scripts/scraper`, `scripts/adapters`, `scripts/utils`, `scripts/config`,
`scripts/ingest.ts`, `scripts/cleanup.ts`, `scripts/board-ingest.ts`, `scripts/board-discovery.ts`,
`scripts/discovery.ts`, `scripts/ats-dry-plan.ts`, `src/lib/ingestion`, `src/lib/jobs/sourcePolicy.ts`,
`.github/workflows`, `SOURCES.md`. On base `8fb95518` the checker scanned 108 files and found no missing scope entry.

**Identifiers:** `linkedin`, `indeed`, `jobspy`, plus the related `naukri`, `glassdoor` and `ziprecruiter`. Matching
ignores case, and each line counts at most once per source.

**States.** Every hit gets exactly one state, never merged:

| State | Meaning |
|---|---|
| `fixture_or_test` | `test_*`, `test-*`, `__tests__/` or `fixtures/` path |
| `comment_or_docs` | Markdown; Python comment or docstring (from `tokenize` and `ast`); whole-line TS comment; YAML/txt `#` comment; or a reviewed report-text line |
| `disabled` | Code covered by a reviewed gate that is verified at check time. The gate is either a runtime JobSpy block or a deny-list constant block. |
| `not_a_source` | A reviewed line where the name is an employer, not a job source |
| `active_code_path` | Any other code hit. This is fail-closed: a new mention shows up here until it is reviewed. |
| `absent` | Per-source result only: no hits |

**Runtime JobSpy gate**, checked on every run: every site in `JOBSPY_SITES` is in `BLOCKED_JOBSPY_SITES`, and
`run_ingestion.plan_sources({})` plans no `jobspy` source. If either check fails, every JobSpy code hit becomes
`active_code_path`. This is tested by un-blocking `indeed` with a patch.

### Result on `origin/main` 8fb95518

| Source | Overall | active | disabled | not_a_source | fixture/test | comment/docs |
|---|---|---|---|---|---|---|
| linkedin | **disabled** | 0 | 4 | 1 | 7 | 9 |
| indeed | **disabled** | 0 | 6 | 0 | 8 | 9 |
| jobspy | **disabled** | 0 | 34 | 0 | 82 | 15 |
| naukri | disabled | 0 | 4 | 0 | 4 | 9 |
| glassdoor | disabled | 0 | 3 | 0 | 4 | 5 |
| ziprecruiter | disabled | 0 | 1 | 0 | 0 | 2 |

### Findings by file (non-test)

| File | Evidence | State |
|---|---|---|
| `scripts/scraper/fetch_aggregators_and_india.py:51` | `JOBSPY_SITES = ("linkedin", "indeed", "naukri")` | disabled (runtime gate) |
| `scripts/scraper/fetch_aggregators_and_india.py:54` | `BLOCKED_JOBSPY_SITES = frozenset({"linkedin", "indeed", "naukri"})` | disabled (this line is the gate) |
| `scripts/scraper/fetch_aggregators_and_india.py:155-334` | `run_jobspy_scrape_in_subprocess`, `fetch_jobspy_india`. `:263` filters out blocked sites and returns `([], None)`; `:318` drops rows from blocked sites | disabled (runtime gate) |
| `scripts/scraper/fetch_aggregators_and_india.py:5,52,114,166,255,257` | module and function docstrings, `#` comments | comment_or_docs |
| `scripts/scraper/run_ingestion.py:206-208` | JobSpy is planned only `if any(s not in BLOCKED_JOBSPY_SITES ...)`, which is false today | disabled |
| `scripts/scraper/run_ingestion.py:49,65,289,347-348,857` | import, `PARTIAL_COVERAGE_SOURCES`, test hook, dispatch lambda, `--source` help text | disabled (unreachable while the gate holds) |
| `scripts/scraper/persistence.py:26` | `"jobspy"` in the `source_type` allow-list | disabled (no producer while the gate holds) |
| `scripts/scraper/requirements.txt:9` | `python-jobspy==1.4.1` | disabled: the package is **still installed** by `python-ingest.yml` and `ci.yml` but is never planned (see the owner note) |
| `scripts/scraper/intake_triage.py:36` | `JOB_SOCIAL_HOSTS` (linkedin/indeed/glassdoor/naukri hosts) | disabled (intake rejects these hosts) |
| `scripts/scraper/enrichment.py:654` | `"linkedin"` in `bigtech_names` | not_a_source (employer name) |
| `scripts/utils/polite-fetch.ts:60-69` | `FORBIDDEN_DOMAINS` (linkedin/indeed/naukri/glassdoor/ziprecruiter/`jobspy`) | disabled (fetch deny-list) |
| `scripts/discovery.ts:647` | `!name.includes('Glassdoor')` | disabled (exclusion filter) |
| `src/lib/jobs/sourcePolicy.ts:8` | `HIDDEN_SOURCE_TYPE = "jobspy"` | disabled (legacy rows hidden on read) |
| `scripts/board-ingest.ts:20`, `scripts/board-discovery.ts:13`, `scripts/ats-dry-plan.ts:12` | header comments listing banned domains | comment_or_docs |
| `scripts/ats-dry-plan.ts:717` | "Strictly 0 requests to LinkedIn, Indeed, ..." inside the generated report template | comment_or_docs (reviewed line) |
| `.github/workflows/ci.yml:47` | comment about installing `python-jobspy` | comment_or_docs |
| `SOURCES.md:6` | policy line naming the banned boards | comment_or_docs |
| `.github/workflows/ingest.yml`, `python-ingest.yml`, `board-ingest.yml` | no identifiers | absent |
| `scripts/adapters/*`, `scripts/ingest.ts`, `scripts/cleanup.ts`, `src/lib/ingestion/*`, `scripts/config/*` | no identifiers | absent |

**Out of scope, listed for completeness:** product code mentions LinkedIn as a profile URL or a blocked apply host,
not as an ingestion source. Examples: `src/lib/onboarding/step2.ts`, `src/lib/jobs/applyDestination.ts`,
`src/lib/company-profile/*`, `src/lib/companies/logoResolver.ts`. The checker does not scan them.

**Execution limit:** this is a static and import-time check of the code on `main`. It does not prove what ran in
past production workflow runs, and it does not inspect the production `jobs` table for legacy `source_type='jobspy'`
rows. That needs owner-run read-only evidence (owner checklist, item O1).

### Deny-list gates for #890 `_SKIP_HOSTS` and #883 `_THIRD_PARTY` (follow-up to #943)

Two unmerged deny-lists name the audited hosts so that they can be *rejected*:
- `scripts/scraper/ats_discovery.py` `_SKIP_HOSTS`: 22 hosts (#890).
- `scripts/scraper/seed_proposal.py` `_THIRD_PARTY`: 13 hosts (#883).

Without a gate, the fail-closed scan reports their lines as `active_code_path`.

The gates below cover them, **only while every entry in the code has been reviewed**.

**Reviewed file.** `scripts/scraper/preflight_deny_lists.reviewed.json` (`preflight-deny-list-review-v1`):

```json
{"contract_version": "preflight-deny-list-review-v1", "note": "…not owner approval…",
 "lists": {"_SKIP_HOSTS": {"path": "scripts/scraper/ats_discovery.py",
                           "entries": [{"entry": "angel.co", "reason": "former AngelList job board domain; never a company careers page",
                                        "source_ref": "#890 feat/ats-discovery@322512f4 scripts/scraper/ats_discovery.py:41"}, …22]},
           "_THIRD_PARTY": {"path": "scripts/scraper/seed_proposal.py", "entries": [… 13 …]}}}
```

The entries are sorted and unique. An entry whose `reason` or `source_ref` is blank counts as unreviewed. The checker
excludes this file from its own scan, as it does `activation_preflight.py`, because the file names every host by
design.

**Gate logic** (`review_deny_lists`, `deny_list_gates`):
1. Each list is read with `ast` from the module-level assignment and is **never imported**. A list that is not a
   literal tuple, list or set of strings fails as `unparseable`.
2. **Ungated:** a code entry with no reviewed record. The list's status becomes `failed`, and the report names
   `{entry, list, path, line}`. The list's block lines then get an explicit `active_code_path` gate whose reason
   names the ungated entries. So any audited host in the block fails the scan, and `audit_passed` is false.
3. **Stale:** a reviewed record no longer in the code. It is listed as `stale` with a warning. The list can still
   pass, and other gates are untouched.
4. **`source_absent` / `list_absent`:** the file, or the constant, is not on this tree (as on `main` today, before
   #890 and #883 merge). This is reported as a warning, never as a silent pass.
5. A missing or invalid reviewed file fails both lists.
6. A mention outside the constant (for example `FALLBACK = "https://linkedin.com/jobs"` elsewhere in the file) is
   not covered by the gate and stays `active_code_path`.

**Report fields added:**
- `deny_list_review`: `{contract_version, status: passed|failed, lists[], warnings[]}`. Each list has `list, path,
  pr, status (passed|failed|source_absent|list_absent), line, code_entries, reviewed_entries, ungated[], stale[],
  problems[]`.
- `audit_passed`: no `active_code_path` hit for any source, **and** the deny-list review passed.

The CLI exits 0 when the audit passes and 1 otherwise (it was always 0 before).

**Results:**

| Tree | `_SKIP_HOSTS` | `_THIRD_PARTY` | `active_code_path` | `audit_passed` | exit |
|---|---|---|---|---|---|
| `main` `22957f7e` (with this change) | `source_absent` | `source_absent` | 0 | true | 0 |
| Temporary merge with #883 `fa2e7aed` and #890 `322512f4` | `passed` (22/22, line 41) | `passed` (13/13, line 46) | 0 | true | 0 |
| The same merge with `"newjobboard.example"` added to `_SKIP_HOSTS` | `failed` | `passed` | 1 each for linkedin, indeed, naukri and glassdoor | false | 1 |

In the last case the report names the ungated entry:
`ungated: [{"entry": "newjobboard.example", "list": "_SKIP_HOSTS", "path": "scripts/scraper/ats_discovery.py", "line": 41}]`.

This changes nothing in `_SKIP_HOSTS` or `_THIRD_PARTY`. Reviewing a deny-list entry is not owner approval, live
readiness or production capacity.

---

## 2. Stack activation preflight

**Merge order (exact):** `#883 → #933 → #937 → #939` (`MERGE_ORDER = (883, 933, 937, 939)`).

All four are draft PRs against `main`, and each one contains the PRs before it. On 2026-11-30, #939's head
`e18f9c96` merges cleanly into `origin/main` `8fb95518` (`git merge-tree`), and the diff is 28 added files with no
modifications. #883's head `fa2e7aed` is behind current `main`, but it only adds files. GitHub showed `mergeable` as
UNKNOWN when checked. Each PR's checks were 9 success, 1 neutral, 1 skipped and 1 pending.

| PR | New files | Outputs (written to `--out-dir`) | Contract | Fixture evidence | Tests (at #939 head) |
|---|---|---|---|---|---|
| #883 | `board_verify.py`, `seed_proposal.py`, `fixtures/board_verify/*` (3), `test_board_verify_seed_proposal.py` | `request_plan.json`, `verification_results.json`, `proposed_seeds.json`, `seed_review_report.json`. Synthetic-only proposals go under `TEST_ONLY_SYNTHETIC_FIXTURE_PROPOSALS_DO_NOT_SEED` | evidence kind `synthetic_fixture` only, no live kind | `intake_report.sample.json`, `fixture_responses.sample.json`, `metadata.sample.json` | 26 passed, 188 subtests |
| #933 | `verified_board_pipeline.py`, `fixtures/verified_board_pipeline/*` (2), `test_verified_board_pipeline.py`, `docs/proposed/verified_board_pipeline_schema.md` | `pipeline_report.json`, `verification_plan.json` (`requests_made: 0`), `checkpoint.json`, `custom_pattern_report.json`, `wave_NNN.json` | `verified-board-pipeline-v1`. First wave cap 200, later waves 1000, batch 50. `RETRY_POLICY` max 3, 404 never retried. Politeness: 1 in flight per host, 1 s gap (Workday 2 s) | 7 rows → 6 companies, 1 duplicate, 2 verified in `wave_001` | 15 passed, 10 subtests |
| #937 | `ingest_scale_plan.py`, `fixtures/ingest_scale_plan/*` (6), `test_ingest_scale_plan.py`, `docs/proposed/ingest_scale_plan_schema.md` | `ingest_scale_plan.json` (shards, entries, outcomes, `cleanup_authorized`, `alerts[]` with `sent: false`) | `ingest-scale-plan-v1` (reads `verified-board-pipeline-v1`). Defaults: shard 50, stale 72 h, lag 48 h, duplicate rate 0.3 | 2 shards. Outcomes: 1 complete, 1 partial, 1 404. 3 alerts, none sent | 13 passed |
| #939 | `ats_coverage_matrix.py`, `fixtures/ats_coverage_matrix/*` (5), `test_ats_coverage_matrix.py`, `docs/proposed/ats_coverage_matrix_schema.md` | `ats_coverage_matrix.json` (`row02`, `row13`, `row76`, `coverage_gap_summary`, `live_coverage_claim: false`) | `ats-coverage-matrix-v1` | 9 rows → 8 companies. 2 adapter candidates, `adapter_built: false` | 16 passed |

**What merging needs:** only owner review and the merge itself (gate `merge_stack`). The PRs add files only. They need
no registry, workflow, environment variable, secret, SQL, migration or deployment change. Every CLI refuses to write
into `data/` or `.github/` (`FORBIDDEN_OUT`).

**Post-merge QA, after each merge in order.** Each item is a code check that authorizes nothing:
1. `python -m pytest -q scripts/scraper/` is green on `main`. The PR's own test file is included and its counts match the table above.
2. The contract constants are unchanged: `verified-board-pipeline-v1`, `FIRST_WAVE_CAP == 200`, `ingest-scale-plan-v1`, `ats-coverage-matrix-v1`.
3. Re-running each CLI on its own fixture reproduces the sample counts in that PR's `docs/proposed/*_schema.md`.
4. `git diff` of the merge touches no file under `data/`, `.github/`, `supabase/` or `src/`.
5. `python -m scripts.scraper.activation_preflight --summary` still reports 0 `active_code_path` hits for linkedin, indeed and jobspy.

**What activation would need later.** All of these are owner actions and none is done here:

| Area | Needed before activation |
|---|---|
| Registry | A reviewed diff adding verified boards to `data/ats-company-registry.json` (277 boards today: greenhouse 139, ashby 100, lever 38) and/or `scripts/scraper/company_seeds.json` (`layer1_public_ats` 29). Gate: `registry_write`. |
| Workflow | Any shard, cadence or source change in `ingest.yml`, `python-ingest.yml` or `board-ingest.yml`. Gate: `workflow_change`. |
| Env / secrets | None new for the stack. Existing write runs use `NEXT_PUBLIC_SUPABASE_URL`/`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`/`SUPABASE_SERVICE_KEY`, `ADZUNA_APP_ID` and `ADZUNA_APP_KEY`. An alert channel would need a new secret (gate `alert_delivery`). |
| SQL | None for the stack. Fetch-event persistence (row 78) is #932's lane, not this stack. |
| Deployment | None. The stack is CLI-only and nothing imports it from the app. |
| Live wave | Gate `live_verification_wave` (§3). |

---

## 3. Verified-board rollout preflight

Before **any** registry write, the owner runs (or approves) these read-only checks and keeps their output with the
approval:

| # | Check | Pass condition |
|---|---|---|
| R1 | **Registry diff** | A reviewed unified diff of only the added `{ats, token}` entries. No existing entry is changed or removed, and every added entry comes from a `wave_NNN.json` record with `status == verified`. |
| R2 | **Board count** | The added count is ≤ the wave's `cap` (200 for wave 1). The registry size after the change is the size before plus the added count. |
| R3 | **Duplicate check** | No added `ats:token` is already in either registry file (#937 `already_registered` = 0 for the added set). Nothing collides with #933's `duplicates` or `conflicting` companies. |
| R4 | **Schema version** | Every added record has `contract_version == verified-board-pipeline-v1`. The registry entries keep the existing shape (`id, name, company, ats, type, token, target, country_hint, enabled`). |
| R5 | **Evidence hash** | Every added record keeps its `evidence_hash`. Re-running #933 on the same export, evidence and `checked_at` reproduces the same hashes, and the `checkpoint.json` `input_fingerprint` matches. |
| R6 | **Rollback file** | A saved copy of both registry files from before the change, plus the exact reverse diff, committed or attached before the write. Rollback is reverting that commit. Nothing is deleted from the database by a rollback, because cleanup safety (§4) never expires jobs from boards that were removed. |

**First live verification wave (proposal only, not run):**

- Input: a real supplied company export, run through #933 with `evidence_kind = cached_response` evidence that the owner collects. #933 makes no requests itself.
- Size: at most `FIRST_WAVE_CAP` = 200 boards, ordered by source row as #933 already orders them.
- Scope: Greenhouse, Lever and Ashby first, because they support conditional GET (#937 `CONDITIONAL_CAPABLE`). SmartRecruiters and Workday come later, with Workday kept to `max_pages=1` partial coverage.
- Politeness: #933 `POLITENESS` (1 in flight per host, ≥ 1 s apart, Workday 2 s) and `RETRY_POLICY` (max 3 attempts, 429 → 300 s cooldown, 404 never retried).
- Output: `wave_001.json`, then the R1–R6 checks, then owner approval of `registry_write`. Nothing in the wave is enabled until that approval exists.
- Abort: stop the wave on any 429 storm (more than 5 % of boards rate-limited) or on any non-ATS host in a candidate URL.

---

## 4. Ingest scale/health preflight

These checks must pass, using #937's `ingest_scale_plan.json` on the real wave, before **any** workflow change:

| # | Check | Pass condition |
|---|---|---|
| H1 | Shard plan | Every planned board is in exactly one shard. Shard ids are stable when rerun (same input gives the same `<provider>-<nnn>-<sha10>`). No provider host is split across interleaved shards. `remaining_shards` is correct after a simulated resume. |
| H2 | Shard size vs. runtime | The shard size (default 50) times the per-host interval fits inside the 90-minute `python-ingest.yml` job timeout. This is checked by arithmetic, not by a run. |
| H3 | Unplanned records | Every `unplanned` record has a reason (`contract_version_mismatch`, `not_verified`, `missing_board_id`, `missing_evidence_hash` or `duplicate_proposal`), and none of them is silently dropped. |
| H4 | Conditional GET | `enabled: true` only for Greenhouse, Lever or Ashby with provider-policy evidence. `cadence` is `unchanged` unless the owner sets it. |
| H5 | Health states | Each board's outcome maps to #895's vocabulary. A 429 is `deferred` with a 300 s cooldown, and a 404 is a `warning`, not a failure. |
| H6 | **Cleanup safety** | `cleanup_authorized` is true **only** for `complete` boards that are not in `PARTIAL_COVERAGE_SOURCES` and have `rows_seen > 0`. A job count alone (arrivals, `sample_job_count`) never makes a board complete. The existing runner guard, which withholds all writes and expiry when any source in a cohort fails, is unchanged. |
| H7 | Metrics separation | `fetch_metrics` and `arrival_metrics` are reported separately and never summed. |
| H8 | **Alerts stay disabled** | Every alert has `sent: false` and `alerts_sent` is false. No alert channel, webhook or secret is added. Delivery is a separate owner gate (`alert_delivery`). |

**Approval checklist for a workflow change** (owner gate `workflow_change`): H1–H8 attached. The proposed YAML diff
is reviewed. It keeps the `ingest-pipeline` concurrency group, the `WRITE PRODUCTION AND EXPIRE` confirmation, the
cohort split and the watchdog gate. It goes through a dry-run dispatch first. The rollback is reverting the YAML
commit.

---

## 5. Row 76: adapter gate

The adapter candidates from #939 (`row76.adapter_candidates[]`) are **fixture or supplied-export evidence only**.
Each one has `adapter_built: false` and `works_live: "unknown"`. A repeated URL pattern does not show that an adapter
is needed or that it would work. The fixture candidates (`<domain>/careers` ×2, `ats:workable` ×2) are synthetic.

Before **building or activating** any new adapter, all of these are required (`gate_status("adapter_build")`):

1. A **real supplied export run**: #939 run on the owner's real ~16k-company export (`kind: real_supplied_export`,
   `company_rows > 0`, `matrix_contract_version: ats-coverage-matrix-v1`). A fixture run does not count.
2. An **owner approval** for the `adapter_build` gate, recording approver, date and reference, for that one pattern.

**Adapter approval template** (`ADAPTER_APPROVAL_TEMPLATE`). Each field is required:

| Field | What to supply |
|---|---|
| `pattern` | The exact #939 `pattern` (for example `ats:workable`) and its count in the real export |
| `sample_source_rows` | ≤ 5 `source_row` values plus `source_version` from the real export |
| `url_shapes` | `observed_url_shapes`, plus the public listing endpoint the adapter would call |
| `vendor_evidence` | Proof that the vendor provides a public listing API or feed for employers: vendor docs URL or terms reference. The owner judges whether it is permitted. |
| `fixture_cases` | All `REQUIRED_FIXTURE_CASES` from #939 (200 with jobs, 200 empty, 404, 429, timeout, ...), recorded from cached responses |
| `rate_limit_rules` | Per-host concurrency, minimum interval and Retry-After handling, no looser than #933 `POLITENESS`/`RETRY_POLICY` |
| `failure_behavior` | Per-board isolation: a 404 is a warning, a 429 is deferred, a timeout or malformed response fails without cleanup. A partial-coverage adapter never expires jobs. |
| `rollback` | A feature flag or registry removal that disables the adapter without a deploy, with no job expiry on disable |

No custom career-page adapter and no AI-based scraping is built here.

---

## 6. Row 53: owner decision packet for new countries

`row53_packet(matrix)` turns #939's `ats_coverage_matrix.json` (`row13.countries`, `coverage_gap_summary`) into one
decision row per country. For each country the owner fills in:

| Field | Source / default |
|---|---|
| `country_field_quality` | `explicit`, `missing_or_unrecognized` (UNKNOWN) or `conflicting` (CONFLICTING), from #939's explicit-field-only country rule |
| `companies_with_supported_board` | `verified_supported + already_registered` (supplied export only) |
| `unverified_candidates` | `unverified_candidate` |
| `missing_source_coverage` | `unsupported_ats + custom_page + ats_incomplete` |
| `conflicting_ats` | `conflicting_ats` |
| `licensing_procurement` | **`unresolved`** (the owner records the licence or procurement decision and its reference) |
| `refresh_cadence` | `owner_to_decide` (for example every 4 h like the current schedule, or daily) |
| `live_job_total` | `not_measured` |
| `decision` | `pending_owner` |

At the packet level: the unknown- and conflicting-country company counts, `procurement_complete: false`,
`country_coverage_claim: false` and `live_coverage_claim: false`. This packet does not claim procurement, country
coverage or live job totals, and it does not change the country dropdown.

---

## 7. Owner action checklist

These owner actions are listed separately from the code checks in §2. Each one maps to an `OWNER_GATES` entry and is
blocked until approved.

- [ ] **O1 (row 51):** Optionally run a read-only production count of `jobs` rows with `source_type = 'jobspy'`, and
  review recent `python-ingest` run reports for any `jobspy:*` source entry. Decide whether `python-jobspy==1.4.1`
  should stay pinned in `requirements.txt`. It is installed on every ingest and CI run but never planned. Removing it
  is a separate code change, and the decision belongs to the owner.
- [ ] **O2 (`merge_stack`):** Review and merge #883 → #933 → #937 → #939, running the post-merge QA in §2 after each merge.
- [ ] **O3 (`live_verification_wave`):** Supply the real company export and cached evidence, then approve wave 1 (≤ 200).
- [ ] **O4 (`registry_write`):** Approve the registry diff after R1–R6 pass.
- [ ] **O5 (`workflow_change`):** Approve any ingest workflow change after H1–H8 pass.
- [ ] **O6 (`alert_delivery`):** Choose a channel and secret. This stays disabled until then.
- [ ] **O7 (`adapter_build`):** Approve one pattern at a time, using the §5 template and a real export run.
- [ ] **O8 (`country_rollout`):** Complete the §6 packet per country, including the licensing or procurement decision.

---

## 8. Closeout: row status

| Row | Code-complete offline | Owner-gated | Live-verification-gated |
|---|---|---|---|
| 02 (supplied-export inventory) | yes: #939 `row02`, once merged | merge, real export run | yes: live coverage and job totals are not claimed |
| 13 (country inventory) | yes: #939 `row13` | dropdown and SQL decision (frontend/backend lane), country rollout | yes |
| 46 (ingest health) | yes: #937 health states and alerts (`sent: false`) | merge, alert delivery, workflow change | yes: real fetch events |
| 51 (source-policy execution) | yes: this audit, 0 active paths for linkedin/indeed/jobspy on `main` | O1: production row check and dependency decision. No legal conclusion is made here. | partly: past-run evidence |
| 53 (data licensing / new countries) | template only (`row53_packet`) | **yes**: licensing and procurement are unresolved | yes |
| 76 (adapter candidates) | candidate list only (#939). **No adapter is built.** | **yes**: real export run plus per-pattern approval | yes |
| 81 (shard plan) | yes: #937 shards and resume | merge, workflow change | yes: runtime fit (H2) |
| 82 (cleanup safety) | yes: #937 `cleanup_authorized` rule | merge | yes: real complete-board evidence |
