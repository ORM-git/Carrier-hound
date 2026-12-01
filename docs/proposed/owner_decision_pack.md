# Owner decision pack: gated ranking rows, flip checklists, whole-board ledger (proposed)

This is docs only, plus offline replays (`src/app/api/jobs/recommended/__tests__/flipReplay.test.ts`). Nothing here
implements a gated row, flips a flag or touches production. **Every cost, time or size figure is an agent estimate**,
marked *(est.)*. Check vendor prices on the day you decide.

**State this pack is written against (1 Dec):**
- On main: #990 (row 71 contract), #986 (row 68 contract), #980 (rows 63/64 evidence) and #974 (row 62 harness).
- In review, flags off: #995 (row 71 wiring), #1000 (row 73 cache wiring, stacked on #995 with #978 merged in) and #1001
  (#986 validator).

---

## 1. Rows 61/62: judged labels, calibration and NDCG@10

**Decision needed:** whether, and how, to produce a judged relevance set (profile × job, graded 0–3, plus eligibility).
Without it, scores stay uncalibrated, NDCG is harness-only, and no "better ranking" claim is possible.

| Option | What it is | Cost / effort *(est.)* | Tradeoff |
|---|---|---|---|
| A. Owner-judged starter set | Owner grades ~200 pairs across ~10 test profiles | ~4–6 h owner time; no spend | Fast and private (own or test profiles only). Too small for calibrated bands, but enough for a first measured NDCG@10 |
| B. Contract judges | 2 judges, double-graded sample, rubric | ~500–1,000 pairs at ~$1–1.5 per judgment, so ~$600–3,000 | Supports agreement stats and calibration. Needs a privacy scope: judges must not see real user profiles |
| C. Synthetic only | Status quo | $0 | Rows 61/62 stay Partial/Blocked. Metrics prove the harness only |

**Recommendation:** A now. Add B only if A shows ranking changes worth measuring.

**What unblocks:**
- `ndcgAt10Evidence` (#974, merged) moves from `harness_only` to `measured_on_supplied_set`.
- #934 `rankingQualityEvidence` gets a judged mode.
- With roughly 1–2k judged pairs *(est.)*, calibrated row 59 bands become possible.
- Nothing is built until a label set file is supplied.

## 2. Row 65: semantic / vector retrieval

**Decision needed:** whether to add a semantic retriever, and if so, which provider and store, plus a cost ceiling.

| Option | Cost *(est.)* | Tradeoff |
|---|---|---|
| A. pgvector in the existing Supabase | One-off embedding of ~1M jobs × ~500 tokens with a small embedding model, roughly $10–50. Re-embed on model change. Storage ~1M × 1,536 dims × 4 B ≈ 6 GB, which likely needs a larger DB plan, ~$25–100+/month | One system. Needs a migration and index (owner SQL) |
| B. Hosted vector DB | ~$50–150+/month at this size, plus embedding cost | Separate system, credentials and sync job |
| C. No semantic retrieval | $0 | Recall limited to lexical and preference retrieval |

**Recommendation:** C until rows 63/64 (lexical) are live and section 1 gives judged data that can show lift. Then A.

**What unblocks:**
- #935 `vectorRetrievalGate`.
- A real semantic retriever for #983's union, and with it the row 66 wiring.
- Absent vectors stay `unknown`, never a similarity of 0.

## 3. Row 67: behavioral ranking (events and consent)

**Decision needed:** whether to collect behavior events (impression with position, detail open, apply click, save,
dismiss), and under what consent and retention.

| Option | Cost *(est.)* | Tradeoff |
|---|---|---|
| A. None (status quo) | $0 | Content-only ranking |
| B. Aggregate-only popularity signals | Small events table; ~1–2 engineering days | No per-user profiling. Needs a privacy policy line |
| C. Per-user learned ranking | Events + training/serving; ~2–4 engineering weeks | Needs explicit opt-in, deletion flow and a retention policy |

**Recommendation:** A now. Revisit B after a privacy policy update.

**What unblocks:**
- #935 `behavioralRankingGate`.
- The `behavior` kind in #983, which is declared but absent today.
- Cold start stays content-only. A missing event is never negative feedback.

## 4. Row 48: production capacity

**Decision needed:** approve a measured load run and its targets. No capacity claim is made until this happens.

| Option | Cost *(est.)* | Tradeoff |
|---|---|---|
| A. Staging load run (k6 or similar) against a production-sized dataset | ~0.5–1 day; minimal spend | Real numbers, but staging size and caches differ from prod |
| B. Read-only production measurement off-peak | ~0.5 day | Closest to reality; needs the owner's go and a rollback plan |
| C. No measurement | $0 | Row 48 stays Blocked; no capacity claims |

**Recommendation:** A first, using the plan in #940 (`ROW48_CAPACITY_PLAN`). Then B for confirmation.

**What unblocks:** the row 48 closeout, and realistic TTL and pool sizes for #1000 and section 5.

## 5. Row 68: snapshot storage and build queue

**Decision needed:** where precomputed ranked snapshots live, and what builds them. The #986 contract (merged) and
#1001 validator are ready; serving stays unwired until this is decided.

| Option | Cost *(est.)* | Tradeoff |
|---|---|---|
| A. Upstash Redis (adapter exists; same store as #1000), built lazily on a cache miss | Upstash pay-per-request, roughly $0–30/month at early volume | No queue needed at first. Scheduled rebuilds stay owner-gated |
| B. Postgres snapshots table, plus a scheduled build job | DB storage plus a cron or queue | Durable and queryable. Needs a migration and a workflow/cron (owner) |
| C. Stay per-request (status quo) | $0 | No snapshot gains; tiers keep working via #995 |

**Recommendation:** A, decided together with #1000's storage choice, so one store, one credential set and one region.

**What unblocks:** wiring #986 serving (fresh / labeled stale / expired), with expired snapshots dropped and rebuilt via
#990's `snapshotServing`.

---

## 6. Flip-verification checklists (the owner flips; Agent B never does)

**Where flags live:** Cloudflare Pages project → Settings → Environment variables, per environment (Preview /
Production). Netlify applies only to legacy functions. The route reads them on each request via `getRuntimeEnv` in
`src/app/api/jobs/recommended/route.ts`. Only the exact value `true` turns a flag on. A redeploy may be needed for
env changes to take effect.

**Offline replays.** Each command below was run and gave this output; it is checked in CI with the rest of the suite.

```
$ npx vitest run src/app/api/jobs/recommended/__tests__/flipReplay.test.ts -t "995"
      Tests  6 passed | 8 skipped (14)
$ npx vitest run src/app/api/jobs/recommended/__tests__/flipReplay.test.ts -t "1000"
      Tests  4 passed | 10 skipped (14)
$ npx vitest run src/app/api/jobs/recommended/__tests__/flipReplay.test.ts -t "1001"
      Tests  2 passed | 12 skipped (14)
```

### #995: tier continuation (`TIER_CONTINUATION_ENABLED`)
Prerequisite: #995 is merged. Use a signed-in account whose strict filters exhaust tier 0, for example a saved country
with few matching jobs.

| Step | Do | Expect | Replay |
|---|---|---|---|
| 1 | With the flag unset, save the JSON of `GET /api/jobs/recommended?pageSize=50` (with the account's bearer token) | No `tierProvenance` field; `totalCount` = strict pool | 995.1 |
| 2 | Set `TIER_CONTINUATION_ENABLED=true`, redeploy, repeat | Jobs after the strict ones carry `tierProvenance.tier` 1 (`["geography"]`) or 2 (`["geography","occupation"]`); `totalCount` is larger | 995.2 |
| 3 | Search the response for an end message | No end-of-results field or wording on any page | 995.3 |
| 4 | Find an unknown-requirements job (no job type or salary) | Shown, no label, same score treatment as similar jobs | 995.4 |
| 5 | Compare `matchScore` / `scoreRevision` for ids present in both responses | Identical | 995.5 |
| 6 | **Flip back:** unset the variable, redeploy, repeat step 1 | Same as step 1 | 995.6 |

Explicit filter-bar `country_code`, `location` or `remoteOnly` keep geography hard; with one set, only occupation
widens.

### #1000: shared ranked-list cache (`SHARED_RANKING_CACHE_ENABLED`, `RANKING_POOL_VERSION`)
Prerequisites: #1000 is merged; a storage choice (section 5) has been made; `UPSTASH_REDIS_REST_URL` and
`UPSTASH_REDIS_REST_TOKEN` are in the vault and set as env vars. Keep `TIER_CONTINUATION_ENABLED` unset, because the
cache is bypassed when tiers are on.

| Step | Do | Expect | Replay |
|---|---|---|---|
| 1 | Set `SHARED_RANKING_CACHE_ENABLED=true`, with `RANKING_POOL_VERSION` unset; load Recommended twice | No Redis reads or writes (provider dashboard / `cacheStats`); responses unchanged | 1000.1 |
| 2 | Set `RANKING_POOL_VERSION=<current wave id>`; load twice within 5 min as the same signed-in user | First load writes one key `cc:v1:ranking:u-…:pool-<wave>:…`; second is a hit with an identical body and a single by-id jobs query | 1000.2 |
| 3 | Bump `RANKING_POOL_VERSION`; load twice | Miss (new key), then hit | 1000.3 |
| 4 | **Flip back:** unset both | No Redis calls; flag-off responses | 1000.4 |

### #1001: snapshot policy slot (no flag)
Prerequisite: #1001 is merged. Nothing to flip; it's a pure contract.

| Step | Do | Expect | Replay |
|---|---|---|---|
| 1 | Run the replay | The owner-settled id `owner-2026-12-01-row49-row50` decodes `present`; undecided still decodes `present` | 1001.1 |
| 2 | Run the replay | Any other id decodes `unknown` | 1001.2 |

---

## 7. Whole-board ledger (proposal only; the hosted ledger stays owner-managed)

_Freshness, 1 Dec (Agent B, after main 48016cc2): rows 71 and 73 moved to "wiring merged, flags off". #1001 and #978 are still open, but their content is on main (#1003, #1000), so merging either is now a no-op or a conflict check._

**How this table was built:**
- Rows, titles and "Recorded 30 Nov" come verbatim from #940's copy of the owner's checklist (30 Nov 18:04 IST).
- "PRs" lists every PR whose title cites the row, as of 1 Dec.
- "State now" and "Gate / next" are this pack's classification.

**Summary (86 rows):**
- 23 built (recorded)
- 8 offline half merged, with live verification pending
- 2 wiring merged, flags off (71, 73)
- 13 evidence bundles in review
- 6 blocked with named gates (02, 59, 63, 64, 66, 83)
- 6 owner decisions pending in this pack (48, 61, 62, 65, 67, 68)
- 3 owner decisions settled (49, 50, 51)
- 2 owner decisions open (33, 36)
- 19 in other lanes
- 2 out of scope (03, 52)
- 1 dependency (53)
- 1 recorded only (07)

| Row | Title | Recorded 30 Nov | State now | PRs (from titles) | Gate / next |
|---|---|---|---|---|---|
| 01 | Research method and completeness | Caveat | Evidence bundle in review | #940 draft | #940 evidence boundary; live verification pending |
| 02 | Competitor inventory and country totals | Unknown | Blocked (gate named) | #939 draft | owner-run live inventory query (#939) |
| 03 | Competitor source and scoring internals | Unknown | Out of scope | - | competitor internals |
| 04 | Timing interpretation | Caveat | Evidence bundle in review | #940 draft | #940 evidence boundary |
| 05 | Existing features and payment flow | Partial | Other lane | - | frontend lane (masking/payment) |
| 06 | Deployed frontend baseline | Built | Built (recorded) | - | - |
| 07 | Signed-in jobs feed | Partial | Recorded state; no row-tagged PR found | - | signed-in feed; merge + live verification |
| 08 | Frontend queued-scroll behavior | Built | Built (recorded) | - | - |
| 09 | Guest/Free listing masking | Partial | Other lane | #968 merged, #913 merged, #909 merged, #869 merged | frontend lane (masking) |
| 10 | Paid-only compatibility score | Built | Built (recorded) | - | - |
| 11 | Company identity leakage avoidance | Partial | Other lane | - | frontend lane (masking) |
| 12 | Score accuracy versus display consistency | Partial | Offline half merged; live verification pending | #976 merged, #934 draft | consistency only; calibration is row 61 (this pack) |
| 13 | Country choices versus covered inventory | Partial | Other lane | #939 draft | frontend lane (country-inventory SQL) |
| 14 | Country/location false-positive guards | Built | Built (recorded) | - | - |
| 15 | Occupation versus employer industry | Partial | Evidence bundle in review | #938 draft, #869 merged | #938 data evidence |
| 16 | Seniority and years of experience | Partial | Evidence bundle in review | #938 draft | #938 data evidence |
| 17 | Employment types | Built | Built (recorded) | - | - |
| 18 | Remote/work model labels | Built | Built (recorded) | - | - |
| 19 | Remote allowed countries and timezone | Partial | Evidence bundle in review | #938 draft, #917 merged, #857 merged, #853 merged | #938 data evidence |
| 20 | Multi-location canonical vacancy | Partial | Evidence bundle in review | #938 draft, #920 merged | #938; #920 merged |
| 21 | Salary amount/currency/period | Partial | Other lane | #931 merged | frontend lane (salary display) |
| 22 | Original salary text and no fabricated pay | Built | Built (recorded) | - | - |
| 23 | Job title, employer, identity and Apply URL | Built | Built (recorded) | - | - |
| 24 | Normalized title and occupation code | Partial | Other lane | #919 merged | backend lane (normalization) |
| 25 | Raw HTML and immutable source snapshots | Missing | Other lane | #989 draft, #951 draft, #910 merged | Agent A scraper lane |
| 26 | Description cleaning and section splitting | Partial | Offline half merged; live verification pending | #924 merged, #870 merged | #924 merged; live verification |
| 27 | Normalized required and preferred skills | Partial | Offline half merged; live verification pending | #928 merged | #928 merged; live verification |
| 28 | Education and languages requirements | Partial | Evidence bundle in review | #938 draft, #914 merged | #938; #914 merged |
| 29 | Sponsorship, citizenship and clearance | Missing | Other lane | #921 draft | backend lane (sponsorship) |
| 30 | Employer facts and provenance | Partial | Evidence bundle in review | #938 draft | #938 data evidence |
| 31 | Leadership and company news | Partial | Evidence bundle in review | #938 draft | #938 data evidence |
| 32 | Other jobs from the same company | Built | Built (recorded) | - | - |
| 33 | Funding, investors and H1B history | Missing | Owner decision open (#940) | #940 draft | licensed funding/investor/H1B source |
| 34 | Agency flag and employer aliases | Partial | Offline half merged; live verification pending | #929 merged, #856 merged, #853 merged | #929 merged; live verification |
| 35 | Applicant count, repost and deleted flags | Partial | Other lane | #959 merged, #938 draft | backend lane (lifecycle Drafts) |
| 36 | Third-party social connections | Missing | Owner decision open (#940) | #940 draft | social connections privacy/consent |
| 37 | Provider/source and destination separation | Partial | Evidence bundle in review | #938 draft | #938 data evidence |
| 38 | Job freshness/status timestamps | Partial | Other lane | #958 merged, #953 merged | backend lane (freshness) |
| 39 | Daily new jobs, not repeated fetches | Partial | Evidence bundle in review | #987 draft, #938 draft, #915 merged, #889 merged, #887 merged, #869 merged, #860 merged, #853 merged | #987 draft; several merged |
| 40 | Honest unavailable and stale states | Built | Built (recorded) | - | - |
| 41 | Search/filter UI and mobile layout | Built | Built (recorded) | - | - |
| 42 | Loading, empty, error and Retry | Built | Built (recorded) | - | - |
| 43 | Same-score card/detail revision | Partial | Offline half merged; live verification pending | #976 merged, #934 draft, #869 merged | #976 merged; live trigger needs owner |
| 44 | Company logo fallback | Partial | Evidence bundle in review | #938 draft, #871 merged | #938; #871 merged |
| 45 | Runtime traces and latency budgets | Partial | Other lane | #957 open, #934 draft | backend lane (timing) |
| 46 | Source health and missing-shard checks | Partial | Other lane | #981 merged, #937 merged, #895 draft | Agent A scraper lane |
| 47 | Privacy regression coverage | Partial | Other lane | #869 merged | frontend lane (privacy regression) |
| 48 | Stress and production capacity claims | Unknown | Owner decision pending (this pack) | #940 draft | capacity run (section 4) |
| 49 | Auto-relax location or occupation after pool | Decision | Owner decision settled | #990 merged | owner 1 Dec 14:14; encoded in #990/#995 |
| 50 | Unknown eligibility passes by default | Decision | Owner decision settled | #990 merged | owner 1 Dec 14:41; encoded in #990/#995 |
| 51 | LinkedIn/Indeed/JobSpy policy | Decision | Owner decision settled | #943 merged | owner 25 Nov; execution unverified |
| 52 | Copy competitor labels, code or exact formulas | Out of scope | Out of scope | - | no competitor labels/code/formulas |
| 53 | Full data licensing and new countries | Dependency | Dependency | - | data licensing / procurement |
| 54 | Candidate context from saved preferences before retrieval | Built | Built (recorded) | - | - |
| 55 | Resume/LinkedIn PDF extraction | Built | Built (recorded) | - | - |
| 56 | Structured candidate profile | Built | Built (recorded) | - | - |
| 57 | Parser orchestration and fallback | Built | Built (recorded) | - | - |
| 58 | Separate ATS/resume tool from feed fit | Built | Built (recorded) | - | - |
| 59 | Coverage-aware fit and separate confidence | Partial | Blocked (gate named) | #988 draft, #974 merged, #934 draft | wiring site is page.tsx compareByRecommendedRanking (frontend, owner-approved UI task); #988 contract draft |
| 60 | Score revision completeness/time effects | Built | Built (recorded) | #934 draft | - |
| 61 | Calibrated labels/thresholds | Missing | Owner decision pending (this pack) | #934 draft | judged labels + calibration (section 1) |
| 62 | NDCG@10 | Partial | Owner decision pending (this pack) | #974 merged, #934 draft | harness merged (#974); judged data needed (section 1) |
| 63 | FTS/trigram index foundation | Partial | Blocked (gate named) | #980 merged, #935 draft | owner-run SQL RPC/migration + search-route owners; #980 evidence + staged EXPLAIN |
| 64 | Indexed lexical ranking | Partial | Blocked (gate named) | #980 merged, #952 merged | same gates as 63 |
| 65 | Semantic/vector retrieval | Missing | Owner decision pending (this pack) | - | semantic provider + cost (section 2) |
| 66 | Multi-retriever union | Partial | Blocked (gate named) | #983 draft | real lexical/semantic retrievers (rows 64/65); #983 contract draft |
| 67 | Behavioral ranking/learned L1 | Missing | Owner decision pending (this pack) | - | behavior events + consent (section 3) |
| 68 | Precomputed candidate ranked snapshots | Missing | Owner decision pending (this pack) | #986 merged, #974 merged | offline contract merged (#986); storage/queue choice (section 5) |
| 69 | Stable pagination | Partial | Other lane | #892 draft | search-route owners (stable pagination) |
| 70 | Cursor order correctness | Risk | Offline half merged; live verification pending | #967 merged, #934 draft | #967 merged; live measurement |
| 71 | Expired snapshot drop/backfill and tier continuation | Missing | Wiring merged, flag OFF | #995 merged, #990 merged, #974 merged, #1001 open (content on main via #1003), #1006/#1009 draft (proofs) | owner flip of TIER_CONTINUATION_ENABLED per section 6; live verification |
| 72 | Lean cards and detail on demand | Built | Built (recorded) | #893 merged | - |
| 73 | Shared cache infrastructure | Partial | Wiring merged, flag OFF | #1000 merged, #978 open (content on main via #1000), #1006/#1009 draft (proofs) | storage choice and Upstash credentials (owner); then section 6 flip, tiers off |
| 74 | Request orchestration and CPU budgets | Partial | Other lane | #935 draft | backend lane (CPU budgets) |
| 75 | Score drift | Missing | Offline half merged; live verification pending | #934 draft, #923 merged | #923 merged; live drift job needs owner |
| 76 | Public ATS adapters and tenant registry | Built | Built (recorded) | #939 draft | - |
| 77 | Independent cohorts and source rate limits | Built | Built (recorded) | - | - |
| 78 | Fetch events and complete-board evidence | Partial | Other lane | #970 merged, #969 merged, #964 merged, #963 draft, #962 open, #961 merged, #954 merged, #932 merged, #895 draft | backend lane + Agent A (Python half); #962 held |
| 79 | Authoritative identity versus advisory similarity | Built | Built (recorded) | #938 draft | - |
| 80 | Guarded expiry, archival and reposts | Partial | Other lane | #956 merged, #918 merged | backend lane (lifecycle Drafts) |
| 81 | Conditional fetches and adaptive cadence | Missing | Other lane | #982 draft, #977 merged, #973 merged, #960 merged, #937 merged, #853 merged | Agent A scraper lane |
| 82 | Source, freshness, duplicate and coverage alerts | Partial | Other lane | #979 merged, #955 merged, #937 merged, #916 merged, #854 merged | Agent A scraper lane |
| 83 | Schema and rollout verification | Unknown | Blocked (gate named) | #985 draft, #940 draft | owner-run read-only schema preflight (#985/#940) |
| 84 | Benefits, why-join and recruiter/easy-apply fields | Partial | Offline half merged; live verification pending | #930 merged, #869 merged | #930 merged; live verification |
| 85 | Company URLs, founding year and employee range | Built | Built (recorded) | #938 draft | - |
| 86 | Hidden jobs and applicant counts | Partial | Evidence bundle in review | #984 draft, #938 draft | #984 draft; #938 |
