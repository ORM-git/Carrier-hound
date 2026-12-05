# Checklist closeout (86 rows)

Machine-readable source: `src/lib/checklist/verificationMatrix.ts` (`checklist-verification-matrix-v1`) and `src/lib/checklist/checklistRows.ts`.

`checklistRows.ts` was generated from the owner's 86-row checklist copy (Google Doc, copied 30 Nov 2026 18:04 IST). The recorded status, evidence pointer and gap are verbatim.

## Rules
- **Only live evidence moves a row.** Live evidence is an owner-run, measured result. A synthetic fixture, contract test, docs claim, migration file, dropdown count or screenshot is never live evidence.
- **A gate needs an explicit resolution record** (`gateResolvedBy`). A Decision or Out-of-scope row is never promoted to Built. A resolved decision becomes scoped work.
- **Built rows stay Built** unless live evidence fails.
- **Open PRs and offline contracts do not make a row Built** until merged and verified live, as the source checklist notes.

## Evidence boundaries (rows 01–04)
- **01 Research method:** the PDF was read in full via Claude in Chrome. It is not a recovered backend or an independently reproduced audit.
- **02 Inventory:** option counts and displayed totals are not coverage. No percentage parity or millions-of-jobs deadline follows from them. Blocked on an owner-run live inventory query.
- **03 Competitor internals:** proprietary and out of scope. Only independently specified outcomes are used.
- **04 Timing:** speed evidence must name what it measured: `network_ttfb`, `server_route` or `isolated_compute`, plus the environment and sample count (`speedEvidence`). Speed never proves an index or cache design.

## Row 33: owner decision on funding, investors and H1B history
These questions need owner answers before any code:
- **Datasets:** which licensed or official datasets? For example, DOL LCA/PERM disclosure files for H1B, and a licensed funding/investor provider. Which licence terms allow display and redistribution?
- **Refresh:** cadence, who pays, and what the cost ceiling is.
- **Matching:** employer matching to `companies` must use authoritative identity (row 79), never name similarity alone.
- **Unknown behaviour:** with no sourced record, show nothing or "not available". Never "no funding" or "no H1B history".
- **Scope:** is this optional scope? The checklist says it is not needed to repair the feed.

No data is procured and no code implies coverage.

## Row 36: owner decision on third-party social connections
These questions need owner answers before any build:
- **Privacy scope:** whose connections, and which networks?
- **Consent:** an explicit opt-in per user, revocable at any time.
- **Data source:** an official API under its terms. No scraping.
- **Retention:** period, deletion on opt-out, and audit.
- **Opt-out:** a single control that stops collection and deletes stored data.
- **Legal/policy review:** an owner decision. This bundle draws no conclusion.

The feature is not built.

## Row 48: capacity test plan
The plan is `ROW48_CAPACITY_PLAN`:
- **Environment:** a staging clone, never production.
- **Dataset:** 100k and 1M synthetic rows.
- **Concurrency:** 10, 50 and 200.
- **Routes:** search, recommended and detail.
- **Rollback:** drop the staging dataset.

Before a run, the owner must set the p50/p95 targets, the error budget and the cost cap; `capacityPlanReady` reports which of these are still missing. No million-job or production-capacity claim is made without measured results.

## Row 83: read-only schema preflight
`docs/proposed/row83-schema-preflight.READONLY.sql` covers:
- the migration ledger
- the `jobs_source_source_job_id_unique` constraint
- indexes on jobs and companies
- jobs columns
- table sizes
- two EXPLAIN plans

It runs in a READ ONLY transaction and is rolled back. The criteria are in `ROW83_PREFLIGHT.criteria`. It was not executed.

## Gate rows 49–53
- **49 and 50:** user decisions.
- **51:** settled policy. Its execution is unverified, and it is not a build task.
- **52:** out of scope.
- **53:** a licensing and procurement dependency.

These rows are gates only, never code tasks.

## All 86 rows
| Row | Title | Recorded | Closeout | Gate | Evidence |
|---|---|---|---|---|---|
| 01 | Research method and completeness | Caveat | Partial | evidence boundary recorded; live verification pending | PDF p1, method and appendix |
| 02 | Competitor inventory and country totals | Unknown | Blocked | needs owner-run live inventory query; option counts are not coverage | PDF 3.2-3.5; src/lib/countries.ts:14-30 |
| 03 | Competitor source and scoring internals | Unknown | Out of scope | competitor internals are proprietary; independently specified outcomes only | PDF 3.5,4.4,5.5,6.1,10 |
| 04 | Timing interpretation | Caveat | Partial | evidence boundary recorded; live verification pending | PDF 4.2,7 |
| 05 | Existing features and payment flow | Partial | Partial | merge + live verification pending | recommended/route.ts:535-560; displayScore.ts:30-35 |
| 06 | Deployed frontend baseline | Built | Built | none | Parent release evidence; PRs738-740 |
| 07 | Signed-in jobs feed | Partial | Partial | merge + live verification pending | Live check22:18 relayed by parent |
| 08 | Frontend queued-scroll behavior | Built | Built | none | jobsPaginationIntegration.test.tsx; page.tsx:978-1250; PR740 |
| 09 | Guest/Free listing masking | Partial | Partial | merge + live verification pending | recommended/route.ts:480-560; search/route.ts:323-325 (salary masked unless isPro) and 538-544 (minSalary applied only where salary exists); pro/route.ts; 27 Nov 22:12-22:21 IST live UI after #867 (guest, Free, mobile and desktop): 'Verified Employer' placeholder, tiles masked. 30 Nov live check: Free (xbsuryakant+cmtest1) and Pro on the minSalary=100000 search - Free 'Salary unlisted' on its results, Pro full ranges on its results; different job sets, no identical-ID comparison yet (screenshots inspected); owner instruction WhatsApp 24 Nov 16:59:16 and 18:29:00 IST. #869 d3976f6d test-only contract tests (mocked Supabase, not RLS or live DB proof). |
| 10 | Paid-only compatibility score | Built | Built | none | Owner change: WhatsApp wamid ...EhgWM0VCMDQxNTI1Qzg3QUQ0MDVCOTNCRQA= (09:11:09), ...EhgWM0VCMDgxODVBM0Y4NjE1NTI1OEI5RAA= (09:12:50), ...EhgWM0VCMDZDQ0E1OEYyOTY0NkRDNzhDNQA= (09:13:12). #878 squash 3ff42047 on main (ancestor of a15abed5). Live check 30 Nov: six screenshots (Free desktop/mobile list and detail, guest desktop/mobile list) plus a read-only API transcript; guest matchScore null, Free numeric; company, apply URL, description, skills and sub-scores masked in both. Superseded old proof: #867 d36dc6a1 and the 27 Nov live null-score check. |
| 11 | Company identity leakage avoidance | Partial | Partial | merge + live verification pending | recommended/route.ts:480-560; search/route.ts:291-325; 27 Nov 22:12-22:21 IST live UI after #867 (guest, Free, mobile and desktop): employer shown only as 'Verified Employer' placeholder, tiles masked; Free recommended response lacks description, company, skills, salary, applyUrl on one page. Not an endpoint, join or RLS audit |
| 12 | Score accuracy versus display consistency | Partial | Partial | merge + live verification pending | PR #753; reviewed actual renderer and 29 focused tests; source merge 1641acc9 |
| 13 | Country choices versus covered inventory | Partial | Partial | merge + live verification pending | countries.ts:14-76; jobs/eligibility.ts |
| 14 | Country/location false-positive guards | Built | Built | none | countries.ts:88-124; jobs/eligibility.ts |
| 15 | Occupation versus employer industry | Partial | Partial | merge + live verification pending | highVolumeEnrichment.ts:12-21; schema.sql:9-13,40-42; #869 merge d3976f6d (27 Nov 23:17 IST): test-only contract tests (no runtime change; mocked Supabase, not RLS or live DB proof): occupation/industry classifier output pins, not proof of taxonomy completeness |
| 16 | Seniority and years of experience | Partial | Partial | merge + live verification pending | matcher/scoring.ts:155,309,329; jobs/experienceLevels.ts; JobFilterBar.tsx:37 |
| 17 | Employment types | Built | Built | none | employmentTypeMap.ts:2-39; jobFilters.ts:21-24, 39-44; scripts/scraper/fetchers.py L229-239, L530, L583, L633; migration 20261001_ingestion_pipeline.sql L19-21; #884 b38f131b on main 286e2e42 (search/route.ts L319, L905, L941; formatJobType.ts); live canonical Pro check 28 Nov 15:10 IST, one job, screenshots reviewed. |
| 18 | Remote/work model labels | Built | Built | none | jobs/workModel.ts:1-14 |
| 19 | Remote allowed countries and timezone | Partial | Partial | merge + live verification pending | schema.sql:36-39; jobs/eligibility.ts; #857 merge 03fbda71 (27 Nov 15:52 IST): TS ingest remote with no stated geography is unknown, not worldwide (offline test scripts/test-remote-eligibility-fallback.ts). Awaiting a normal ingest run, no DB proof; research notes #853 f2b4b3ce |
| 20 | Multi-location canonical vacancy | Partial | Partial | merge + live verification pending | jobs/service.ts:29-72; highVolumeEnrichment.ts:65-92 |
| 21 | Salary amount/currency/period | Partial | Partial | merge + live verification pending | salary/parser.ts:15-19,41-62; schema.sql:43-47; #789 merge 4a411dee (27 Nov), files verified on main |
| 22 | Original salary text and no fabricated pay | Built | Built | none | salary/parser.ts; recommended/route.ts:501-515 |
| 23 | Job title, employer, identity and Apply URL | Built | Built | none | schema.sql:7-67; jobs/service.ts:29-74 |
| 24 | Normalized title and occupation code | Partial | Partial | merge + live verification pending | highVolumeEnrichment.ts; matcher/scoring.ts |
| 25 | Raw HTML and immutable source snapshots | Missing | Blocked | not built or not verified; needs implementation and live evidence | schema.sql:48-57; ingestion support review |
| 26 | Description cleaning and section splitting | Partial | Partial | merge + live verification pending | descriptionSections.ts:3-43; JobDetailView.tsx:264-273; #792 merge c7aab9bf (27 Nov 17:59 IST): opt-in education/languages sections in descriptionSections.ts, helper only, not wired to the detail view; #870 merge 4220125f (27 Nov 23:34 IST): JobDetailView shows the education and languages sections (JobDetailView.tsx, test jobDetailEducationLanguages). No positive live sample seen yet (jobs with such sections not found), so not live-verified |
| 27 | Normalized required and preferred skills | Partial | Partial | merge + live verification pending | matcher/scoring.ts:27-150; schema.sql:49; #784 merge bff276c1 (27 Nov) |
| 28 | Education and languages requirements | Partial | Partial | merge + live verification pending | resume/types.ts:15-36; descriptionSections.ts |
| 29 | Sponsorship, citizenship and clearance | Missing | Blocked | not built or not verified; needs implementation and live evidence | jobs/eligibility.ts:18-26; jobs/service.ts:29-74 |
| 30 | Employer facts and provenance | Partial | Partial | merge + live verification pending | company-profile/types.ts:3-12,46-52; pro/route.ts:126-162 |
| 31 | Leadership and company news | Partial | Partial | merge + live verification pending | company-profile/types.ts:15-29; JobDetailView.tsx:1169-1171; canary.ts:15-17 |
| 32 | Other jobs from the same company | Built | Built | none | company-profile/types.ts:32-60; JobDetailView.tsx:1175; pro/route.ts:126-162 |
| 33 | Funding, investors and H1B history | Missing | Decision | owner decision: licensed/official funding, investor and H1B datasets (see checklist_closeout.md) | company-profile/types.ts:3,55-56 |
| 34 | Agency flag and employer aliases | Partial | Partial | merge + live verification pending | schema.sql:7-24; company-profile/types.ts; #856 merge 59e65a07 (27 Nov 16:35 IST): offline alias prefix-fallback audit script and test, no enrichment.py change; #853 f2b4b3ce research note |
| 35 | Applicant count, repost and deleted flags | Partial | Partial | merge + live verification pending | jobs/service.ts:29-57; schema.sql:59-66; #868 merge 3eab6612 (27 Nov 22:55 IST): the Recent badge now follows the early-applicant boolean; desktop live 23:05: one 4h card showed 'Early applicant', 7h to 10h cards did not. No natural high-applicant case seen, so the negative case is fixture-proven only. Applicant counts remain unfabricated |
| 36 | Third-party social connections | Missing | Decision | owner decision: third-party social connections privacy/consent scope (see checklist_closeout.md) | jobs/service.ts:29-74; company-profile/types.ts |
| 37 | Provider/source and destination separation | Partial | Partial | merge + live verification pending | applyDestination.ts (classifier, #790); #903 squash on main 966b586fea83110981f820fa8113d6ba3dd174a; live Pro screenshots 30 Nov ~08:12 IST (Twilio detail warning + list labels) and API applyDestination field, inspected; behavior proof only, not a deployed-SHA proof. |
| 38 | Job freshness/status timestamps | Partial | Partial | merge + live verification pending | PR #761; scripts/scraper/fetchers.py; test_posted_at_missing.py; independent review 25 Nov 18:32 IST |
| 39 | Daily new jobs, not repeated fetches | Partial | Partial | merge + live verification pending | stats/route.ts:112-120; source run summaries24Nov; #860 merge fffd0d16 (27 Nov 16:11 IST): discovered_at is insert-only on the TS update path (scripts/ingest.ts, test-discovered-at-insert-only.ts); #853 f2b4b3ce research note. Awaiting a normal ingest run, no DB proof; #869 merge d3976f6d (27 Nov 23:17 IST): test-only contract tests (no runtime change; mocked Supabase, not RLS or live DB proof): retained-metric identity contract on a real Postgres engine (PGlite); fixture behavior, not production counts |
| 40 | Honest unavailable and stale states | Built | Built | none | company-profile/types.ts; enrichment.ts:49-76; JobDetailView.tsx:1122-1175 |
| 41 | Search/filter UI and mobile layout | Built | Built | none | JobFilterBar.tsx; AllFiltersDrawer.tsx; jobs/page.tsx |
| 42 | Loading, empty, error and Retry | Built | Built | none | jobsMobileStates.test.tsx; recommended route.test.ts; jobs/service.ts |
| 43 | Same-score card/detail revision | Partial | Partial | merge + live verification pending | PRs #756/#759; last exact #759 review head 2d5e3150; merge 105e1161; 67 focused + 54 route checks were separate runs, not a full-suite claim; #812 merge c3099fbb (27 Nov), canonical check 02:40 by reviewing agent; #869 merge d3976f6d (27 Nov 23:17 IST): test-only contract tests (no runtime change; mocked Supabase, not RLS or live DB proof): score cache store tests |
| 44 | Company logo fallback | Partial | Partial | merge + live verification pending | PRs #753/#762; service.ts authorized same-ID batch mapping; independent 20-test current-main run; #837 merge c53b00eb (27 Nov, OFF by default); #871 merge f49cbc1c (28 Nov 01:13 IST): client-side display hide of jobs without a renderable employer logo, bounded to 3 extra pages then a manual Load More. Canonical 28 Nov 01:25-01:28 IST, read-only: Pro desktop 48 cards all with loaded images, 0 letter tiles; Pro phone 41 cards, 0 letter tiles (20 loaded at sampling); Free desktop 46 masked tiles unchanged. No natural logo failure seen, so the refill was exercised in tests only; no before/after count. Not the durable server-side hide (#795, #837) |
| 45 | Runtime traces and latency budgets | Partial | Partial | merge + live verification pending | api/routeBudget.ts; observability/slo.ts; recommended/route.ts; search/route.ts:964 |
| 46 | Source health and missing-shard checks | Partial | Partial | merge + live verification pending | observability/sourceHealth.ts; check-source-health.ts; source-health-cron.yml; #791 merged 27 Nov 19:06 IST (69c97d92): opt-in evaluateSourceFreshness in observability/sourceHealth.ts with sourceFreshness.test.ts; no caller in scripts yet (check-source-health.ts does not use it), so it is not active |
| 47 | Privacy regression coverage | Partial | Partial | merge + live verification pending | recommended route.test.ts; pro company-profile.test.ts; search/route.ts; #867 d36dc6a1 adds the Free-null route tests (6 files 144 pass); UI smoke on live 22:12-22:21 IST only; #869 merge d3976f6d (27 Nov 23:17 IST): test-only contract tests (no runtime change; mocked Supabase, not RLS or live DB proof): privacy cross-route extension |
| 48 | Stress and production capacity claims | Unknown | Blocked | needs measured capacity run per row 48 plan (checklist_closeout.md) | docs/slo.md; PDF7limitations; production503evidence |
| 49 | Auto-relax location or occupation after pool | Decision | Decision | user decision: auto-relax location/occupation (row 49) | PDF8.9 step4; currentscopefixed |
| 50 | Unknown eligibility passes by default | Decision | Decision | user decision: unknown eligibility default (row 50) | PDF6.6 step1 |
| 51 | LinkedIn/Indeed/JobSpy policy | Decision | Decision | settled policy (owner 25 Nov); execution unverified, not a build task | Owner WhatsApp 25 Nov: wamid ...EhgWM0VCMDI0MkYxQTM4QTgzNDhDQkY5OQA= (12:04:44), ...EhgWM0VCMDc5NTZGNTNFMzRFQzZBODE0QwA= (12:06:09), ...EhgWM0VCMDEwRTY3NjE1RTgzQ0M3NDQ5MwA= (12:13:20); 24 Nov 22:59:39 ...EhgWM0VCMDFDMkYzREY4QzRDMEE3NzhENAA=; PDF8.1. |
| 52 | Copy competitor labels, code or exact formulas | Out of scope | Out of scope | do not copy competitor labels, code or formulas | PDF6.1-6.3,10 |
| 53 | Full data licensing and new countries | Dependency | Blocked | dependency: data licensing / procurement (row 53) | PDF8.1-8.2; noapprovednewpurchase |
| 54 | Candidate context from saved preferences before retrieval | Built | Built | none | Scoring audit S01; exact main3d647105 |
| 55 | Resume/LinkedIn PDF extraction | Built | Built | none | Scoring audit S02; exact main3d647105 |
| 56 | Structured candidate profile | Built | Built | none | Scoring audit S03; exact main3d647105 |
| 57 | Parser orchestration and fallback | Built | Built | none | Scoring audit S04; exact main3d647105 |
| 58 | Separate ATS/resume tool from feed fit | Built | Built | none | Scoring audit S05; exact main3d647105 |
| 59 | Coverage-aware fit and separate confidence | Partial | Partial | merge + live verification pending | Scoring audit S15; exact main3d647105; #785 merge cc5421fc (27 Nov); scoring.ts:1005-1052 verified on main |
| 60 | Score revision completeness/time effects | Built | Built | none | Merged #756 7b1323ec and #759 105e1161; independent negative controls: 2 salary-period and 7 recency tests fail when only each fix is undone |
| 61 | Calibrated labels/thresholds | Missing | Blocked | not built or not verified; needs implementation and live evidence | Scoring audit S20; exact main3d647105 |
| 62 | NDCG@10 | Partial | Partial | merge + live verification pending | Current src/scripts/tests search at main105e1161 found no working NDCG/precision@10/eligible-recall implementation; next step: row 62 |
| 63 | FTS/trigram index foundation | Partial | Partial | merge + live verification pending | Scoring audit Q02; exact main3d647105 |
| 64 | Indexed lexical ranking | Partial | Partial | merge + live verification pending | Scoring audit Q03; exact main3d647105 |
| 65 | Semantic/vector retrieval | Missing | Blocked | not built or not verified; needs implementation and live evidence | Scoring audit Q04; exact main3d647105 |
| 66 | Multi-retriever union | Partial | Partial | merge + live verification pending | Scoring audit Q05; exact main3d647105 |
| 67 | Behavioral ranking/learned L1 | Missing | Blocked | not built or not verified; needs implementation and live evidence | Scoring audit Q06; exact main3d647105 |
| 68 | Precomputed candidate ranked snapshots | Missing | Blocked | not built or not verified; needs implementation and live evidence | Scoring audit C01; exact main3d647105 |
| 69 | Stable pagination | Partial | Partial | merge + live verification pending | PR #757 5ca7c429; controlled native Chrome390/1440 request traces and inspected pixels; navigation fix #864 live check 20:00 IST; 27 Nov 23:07-23:10 IST canonical, settled list of 63 cards: phone 390 and desktop open at the top, Back restores exact scroll and card offset; desktop forward and deep link at scroll 0 after hydration; read-only, one Pro-state account |
| 70 | Cursor order correctness | Risk | Blocked | cursor-order risk not measured live | Scoring audit C03; exact main3d647105 |
| 71 | Expired snapshot drop/backfill and tier continuation | Missing | Blocked | not built or not verified; needs implementation and live evidence | Scoring audit C04; exact main3d647105 |
| 72 | Lean cards and detail on demand | Built | Built | none | leanList.ts (leanProListFields, experienceBucketsFor); #893 e51ddcc6 and #897 a0f75cb9 on main; leanRanking.test.ts, leanList.test.ts, jobsLeanSelection.test.tsx; live read-only network captures and detail checks on the deployed a0f75cb9 build, 28 Nov 17:42 IST, screenshots reviewed (desktop, 390px and 374px). Offline same-fixture benchmark: old body 83,043 B, new body 22,700 B, comparison script and reproduction steps kept with the lane files. |
| 73 | Shared cache infrastructure | Partial | Partial | merge + live verification pending | Scoring audit C06; exact main3d647105 |
| 74 | Request orchestration and CPU budgets | Partial | Partial | merge + live verification pending | Current main105e1161 and scoped PR #757/#759 review; latest live runtime not rechecked for this ledger |
| 75 | Score drift | Missing | Blocked | not built or not verified; needs implementation and live evidence | Scoring audit P04; exact main3d647105 |
| 76 | Public ATS adapters and tenant registry | Built | Built | none | scripts/ingest.ts:56; ingest.yml; company_seeds.json; fetch_aggregators_and_india.py:51 |
| 77 | Independent cohorts and source rate limits | Built | Built | none | rate_limiter.py:127,137; python-ingest.yml; watchdog_gate.py |
| 78 | Fetch events and complete-board evidence | Partial | Partial | merge + live verification pending | 20261001_phase1_storage_optimization.sql:67-80; run_ingestion.py |
| 79 | Authoritative identity versus advisory similarity | Built | Built | none | ingest.ts:446-473,701-708,923; identity-and-similarity-spec.md; engine.py:623-700 |
| 80 | Guarded expiry, archival and reposts | Partial | Partial | merge + live verification pending | cleanup.ts:17-60,99,195; run_ingestion.py:66,260-264,474-513; retention-cron.ts:8-12 |
| 81 | Conditional fetches and adaptive cadence | Missing | Blocked | not built or not verified; needs implementation and live evidence | ingest.yml; python-ingest.yml; ingestion repository search |
| 82 | Source, freshness, duplicate and coverage alerts | Partial | Partial | merge + live verification pending | check-source-health.ts:6-8; source-health-cron.yml; db-health-probe.yml; capacity-report-cron.yml |
| 83 | Schema and rollout verification | Unknown | Blocked | needs owner-run read-only preflight docs/proposed/row83-schema-preflight.READONLY.sql | supabase/migrations; preflight-company-profile-20261122a.sql; docs/company-profile-rollout.md |
| 84 | Benefits, why-join and recruiter/easy-apply fields | Partial | Partial | merge + live verification pending | descriptionSections.ts:3-43; jobs/service.ts:29-74; PDF5.1; #869 merge d3976f6d (27 Nov 23:17 IST): test-only contract tests (no runtime change; mocked Supabase, not RLS or live DB proof): optional job facts are not manufactured |
| 85 | Company URLs, founding year and employee range | Built | Built | none | company-profile/types.ts:3-12,46-56; PDF5.1 |
| 86 | Hidden jobs and applicant counts | Partial | Partial | merge + live verification pending | jobs/service.ts:29-74; PDF5.1,5.3 |

Totals: Partial 42, Blocked 14, Out of scope 2, Built 23, Decision 5 (86 rows).
