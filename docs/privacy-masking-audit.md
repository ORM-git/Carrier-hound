# Privacy / company-identity leakage audit (86-list rows 47 + 11)

Audit only. No production code changed. Base: main `4bd4754c` (2 Dec 2026).
Policy: owner-2026-12-01-row49-row50 and the 24 Nov salary policy.

- **Guest**: no salary, no company identity, no paid fields.
- **Signed-in Free**: salary when present, empty when absent (the UI then shows "Not disclosed"). No company identity and no paid fields.
- **Pro**: everything.
- **companyGroupId** is `HMAC-SHA256(company_id, COMPANY_GROUP_ID_SECRET)` cut to 12 hex characters (`src/lib/jobs/capping.ts:79-90`). If the secret is missing, non-Pro responses are refused (`capping.ts:93-110`).

Legend: **no** = no leak, with evidence. **LEAK** = the policy is broken (a finding, with a failing test). **design** = deliberate public data, owner scope. **n/a** = the route refuses that audience.

Tests: `PG` = `src/lib/__tests__/paidGatingMatrix.test.ts`, `GM` = `searchCompanyGroupMasking.test.ts`, `XR` = `privacyCrossRouteExtension.test.ts`, `IM` = `privacyIdentityMatrix.test.ts` (this PR), `RT` = `src/app/api/jobs/recommended/__tests__/route.test.ts`, `UI` = `src/components/jobs/__tests__/salarySignedIn.test.tsx`.

## 1. Job and company data paths

| # | Path | Source | Audience gate |
|---|------|--------|---------------|
| P1 | `GET /api/jobs/search` (list) | raw `jobs` with service key; `jobs_public` without one | `getServerEntitlement` `search/route.ts:166`; non-Pro block `:950-985` |
| P2 | `GET /api/jobs/search?id=` (detail) | same | `search/route.ts:300-345` |
| P3 | `GET /api/jobs/recommended` | raw `jobs`; Pro hydration `:640` | non-Pro block `recommended/route.ts:725-756` |
| P4 | `GET/POST /api/jobs/pro` (detail, unlock, same-company related) | raw `jobs`, `job_descriptions` | 401 `pro/route.ts:67,79`; 403 `:88,99` |
| P5 | `POST /api/jobs/top10` | raw `jobs` | 401 `top10/route.ts:108,123`; 403 `:133,146` |
| P6 | `GET /api/jobs/suggest` | `jobs_public.title` only (`suggest/route.ts:102-104`) | none (public) |
| P7 | netlify `jobs-search` (list + `?id`) | mirrors P1/P2 | detail `jobs-search.ts:373-406`; list `:941-965` |
| P8 | netlify `jobs-pro`, `jobs-top10` | raw `jobs` | 401/403 `jobs-pro.ts:42,54,63,81,97`; `jobs-top10.ts:113,129,140,150` |
| P9 | client `service.ts` fallbacks (`getLiveJobs`, `getLiveJobById`, `getAllActiveJobs`) | anon `jobs_public` (`service.ts:678,816,1322,1401,1416`); raw `jobs` inactive probe `:1331` is blocked by RLS (`20261010_lock_paid_jobs_data.sql:46-52`) and selects only non-paid columns (`service.ts:1318-1319`) | anon key |
| P10 | client `JobRadarGlobe` drawer | anon `jobs_public` (`JobRadarGlobe.tsx:544-546`) | anon key |
| P11 | client `lib/api/jobs.ts` facets | `jobs_public` category/country (`jobs.ts:271`) | anon key |
| P12 | `GET /api/radar` | `jobs_public` only (`radar/route.ts:43,75`) | public |
| P13 | `GET /api/stats` + netlify `stats` | counts only | public subset; aggregates need auth (XR X1/X2) |
| P14 | `GET /api/ticker` + netlify `ticker` | raw `jobs` + `companies` (`ticker/route.ts:291-293`; `netlify/functions/ticker.ts:112-113`) | public |

Not serving job data to users today: `fetchActiveJobsWindow` (`src/lib/cron/dailyDigestCron.ts:32`) has no caller. `searchAlertDispatcher` (`src/lib/alerts/searchAlertDispatcher.ts:47-52`) has no production repo or sender wired. Both are listed as pending: they need re-auditing when they get wired.

## 2. Audit table (path x field x audience)

### Paid data and company identity

| Path | Field | Guest | Free | Pro | Evidence | Test |
|------|-------|-------|------|-----|----------|------|
| P1 list | company name | no | no | shown | `search/route.ts:954` constant; Pro `:913` | PG S1, IM I1 |
| P1 list | company_id / companyGroupId | no (HMAC) | no (HMAC) | real id | `search/route.ts:865-867,955`; Pro `:914-915` | GM G1, IM I1/I2 |
| P1 list | logo / domain / slug | no | no | shown | `search/route.ts:981-982` null; Pro `:924-926,943-946` | IM I1 |
| P1 list | salary present | no | shown | shown | `search/route.ts:958-960` (`userId ?`) | PG S1, IM I3 |
| P1 list | salary absent | empty | empty (no invented value) | empty | `search/route.ts:880,958` (`|| ""`) | IM I3, UI |
| P1 list | apply_url / description / skills | no | no | shown | `search/route.ts:950-985` | PG S1 |
| P1 list | **`?company=` filter** | **LEAK** | **LEAK** | ok | `search/route.ts:535-541` filters raw `company`/`company_slug` for every audience | IM F1 |
| P1 list | **`?q=` keyword** | **LEAK** | **LEAK** | ok | `search/route.ts:582,587` ilike on `company`,`description`; FTS `searchFts.ts:26` over `search_vector` = title+company+description (`20261001_filter_upgrades.sql:163-168`) | IM F2 |
| P1 list | **`?salaryMin=`** | **LEAK** | ok (salary visible) | ok | `search/route.ts:544-551` filters `salary_min` for guests | IM F3 |
| P1 list (no service key) | **salary present** | no | **LEAK-inverse: shows empty** | masked (degraded) | `jobs_public` has no salary columns (`20261010_lock_paid_jobs_data.sql:33`); select `search/route.ts:213-216` | IM F4 |
| P2 detail | company name | no | no | shown | `search/route.ts:304` | PG S2, IM I1 |
| P2 detail | company_id / companyGroupId | no (HMAC) | no (HMAC) | real id | `search/route.ts:251-257,305-307` | GM G1/G2, IM I2 |
| P2 detail | logo / domain | no | no | shown | `search/route.ts:312-315,340-343` | IM I1 |
| P2 detail | salary present / absent | no / empty | shown / empty | shown / empty | `search/route.ts:327-329` | PG S2, IM I3 |
| P2 detail | apply_url / description / skills | no | no | shown | `search/route.ts:325,330,335` | PG S2 |
| P2 detail (inactive) | all paid | masked | masked | name, salary, apply masked; skills and companyId still sent (observed, owner scope) | `search/route.ts:304,325-330` | GM G3 |
| P3 recommended | company name | no | no | shown | `recommended/route.ts:729`; Pro `:689` | PG S3, IM I1 |
| P3 | company_id / companyGroupId | no (HMAC) | no (HMAC) | real id | `recommended/route.ts:665-677,730`; Pro `:690-691` | RT, IM I2 |
| P3 | group secret missing | 503 | 503 | n/a | `recommended/route.ts:665-677` | RT, IM I4 |
| P3 | logo / domain | no | no | shown | `recommended/route.ts:749-750` null; Pro `:715-718` | IM I1 |
| P3 | salary present / absent | no / empty | shown / empty | shown / empty | `recommended/route.ts:733-735` (`isSignedIn ?`); Pro `:694-696` | PG S3, IM I3 |
| P3 | apply_url / description / skills | no | no | shown | `recommended/route.ts:743-746` | PG S3 |
| P4/P5/P8 | everything | n/a (401) | n/a (403) | shown | see P4/P5/P8 gates above | PG S4-S6, S9-S10 |
| P6 suggest | titles only | no | no | no | `suggest/route.ts:102-104` | PG S7 |
| P7 netlify list | name / id / logo / salary | no / HMAC / no / no | no / HMAC / no / shown | shown | `jobs-search.ts:941-945,964-965` | PG S8, GM G6, IM I1-I3 |
| P7 netlify detail | name / id / logo / salary | no / HMAC / no / no | no / HMAC / no / shown | shown | `jobs-search.ts:373-376,396,404-406` | PG S8, IM I1-I3 |
| P7 netlify | **`?company=`, `?q=`, `?salaryMin=`** | **LEAK** | **LEAK** (company, q) | ok | `jobs-search.ts:546-552,555-562,587,592` | IM F1-F3 |
| P9 service fallbacks | company / salary / paid | no (view constants) | no; **salary present shows empty** | via `/api/jobs/pro` only | view `20261010_lock_paid_jobs_data.sql:32-36`; `service.ts:385-386,1317-1324` | PG S11-S14, IM F4 |
| P10 globe drawer | company / apply_url | no ("Verified Employer", null) | no | no (view) | `JobRadarGlobe.tsx:546,603,612` | view constants (no route test: client component) |
| P10 globe drawer | salary present | no | **shows "Not disclosed"** (same root as F4) | same | `JobRadarGlobe.tsx:609,2413`; `salary_text` NULL in the view | IM F4 (same root, view has no salary) |
| P11 facets | category / country counts | no | no | no | `jobs.ts:271-273` (`company.ilike` hits the view constant, so it cannot narrow by real company) | not needed |
| P12 radar | topCompanies | no (placeholder filtered) | no | no | `radar/route.ts:43,198,222`; `radarCompanies.ts:5-11` | XR X3 |
| P13 stats | aggregate counts | no (subset) | counts | counts | XR header | XR X1/X2 |
| P14 ticker | company name + logo + title + posted_at | **design** | **design** | shown | `ticker/route.ts:291-293,376-380`; `netlify/functions/ticker.ts:112-113,311` | not tested (owner scope, see F5) |

### Raw location / type policy (kept apart from paid data)

Location, remote scope, country, job type, category, seniority and posted date are **not paid fields**. Every audience sees them, by design. They come from the same columns the `jobs_public` view exposes (`20261010_lock_paid_jobs_data.sql:9-31`).

| Path | Field | Guest | Free | Pro | Evidence |
|------|-------|-------|------|-----|----------|
| P1 list | location / type | shown | shown | shown | `search/route.ts:956,970` (non-Pro), `:916,933` (Pro) |
| P2 detail | location / type | shown | shown | shown | `search/route.ts:308,323` |
| P3 | location / type | shown | shown | shown | `recommended/route.ts:731,741` (non-Pro), `:692,702` (Pro) |
| P7 | location | shown | shown | shown | `jobs-search.ts:377` (detail), `:908` (Pro list), masked list block `:941-965` |
| P9/P10/P12 | location / country / remote scope | shown | shown | shown | `service.ts:385-386`; `JobRadarGlobe.tsx:546`; `radar/route.ts:43` |

Classification: these fields are public and are not a leak. Combined with title and posted date, they are the join key that makes the ticker (F5) correlatable.

## 3. Findings

| # | Finding | Failing test (`it.fails`, plus a passing EVIDENCE twin) | Evidence |
|---|---------|------------------------------|----------|
| F1 | A non-Pro `?company=<name>` narrows results to that company's masked jobs. This tells the caller which masked job belongs to which employer. | `IM > FINDINGS F1-F3 > POLICY F1 company filter on {search list, netlify list} / {guest, free}` | `search/route.ts:535-541`; `netlify/functions/jobs-search.ts:546-552` |
| F2 | A non-Pro `?q=` matches the masked `company` and `description` columns, through ilike and through FTS. | `POLICY F2 keyword on company …`, `POLICY F2 keyword on description …` | `search/route.ts:575-589`; `searchFts.ts:26`; `20261001_filter_upgrades.sql:163-168`; `jobs-search.ts:582-592` |
| F3 | A guest `?salaryMin=` filters on a salary the guest is not allowed to see. | `POLICY F3 guest salaryMin on {search list, netlify list} / guest` | `search/route.ts:544-551`; `jobs-search.ts:555-562` |
| F4 | A signed-in Free user on `jobs_public` paths sees empty salary for a job that has one, so the UI shows "Not disclosed". Paths: search without a service key, client direct fallbacks, globe drawer. Policy says "Not disclosed" only when salary is absent. | `IM > FINDING F4 > POLICY search list, no service key …`, `POLICY service.getLiveJobById direct fallback …` | view has no salary columns (`20261010_lock_paid_jobs_data.sql:33`); `service.ts:1318-1325`; `JobRadarGlobe.tsx:609,2413` |
| F5 | The ticker serves real company, logo, title and posted_at to guests. A guest can join on (title, posted_at) against the masked feed's (title, postedAt) and unmask that job's employer. | none: XR records the ticker as a deliberate marketing surface that the owner asked for. **Owner decision needed**, not codified. | `ticker/route.ts:376-380`; masked feed `search/route.ts:979` (postedAt), `recommended/route.ts:747` |
| O1 | Observed, owner scope: Pro inactive detail still sends skills, matchScore and the real companyId. | pinned as observed in GM header | `search/route.ts:304-307,331-335` |

Every fix needs route, view or UI changes. All of them are out of scope here (tests and docs only), so they are reported and not fixed. Fixing F1-F3 changes `/api/jobs/*` result sets that the flag-flip probes measure, so it needs owner timing.
