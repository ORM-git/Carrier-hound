# Post-deploy live check kit (rows 44, 47, 86, 9, 11)

One command, right after a deploy:

```bash
node docs/verify/post-deploy.check.mjs
```

The script only sends plain GETs to `https://careermonke.com` (8 requests, hard cap 20). It never logs in, never writes, and never contacts another site.

- Each check prints `PASS`, `FAIL` or `SKIPPED` with its URL and reason. The reason is a count plus job ids; tokens and response bodies are never printed.
- The exit code is 1 on any FAIL.
- Inputs it builds on (not edited):
  - privacy matrix and smoke checklist (#1037, `docs/privacy-smoke-checklist.md`)
  - signed-in feed gating pack (#1066)
  - logo hide rollout (#1054, `src/lib/companies/logoDisplayPolicy.ts`)
  - Hidden Jobs unhide and dedupe (#1078)
  - the open audits #1098 and #1107 (read only)

## Automatic checks (guest, no login)

| # | GET | Check | PASS when |
|---|---|---|---|
| A1 | `/api/jobs/search?page=1&pageSize=20` and `page=2` | row 47 identity | `company` is a mask label - "Company hidden", or the view's legacy "Verified Employer", and the check script accepts either; `companyId`/`company_id` absent or null; `companyGroupId` absent, null or 12 lowercase hex characters |
| A2 | same | row 47 apply URL and paid text | `applyUrl`, `apply_url` and `description` blank; `skills` empty |
| A3 | same | rows 9/11 guest salary | `salary` ""; `salary_display`, `salary_original`, `salary_min` and `salary_max` null or absent |
| A4 | same | row 44 guest logo | `logoUrl`, `logo_url`, `companyLogoUrl` and `companyDomain` null or absent (guests get no logo source at all) |
| A5 | same | row 86 applicant count | each of `applicantCount`, `applicant_count`, `applicantsCount`, `applicants_count` and `applicants` is absent, null, or a stated non-negative integer. A string like "low" or "few" is a FAIL. |
| A6 | same | per-user score | `matchScore` null for guests; `isPro` false |
| A7 | pages 1 and 2 | row 86 (API side) | no job id repeats across the two pages |
| A8 | `/api/jobs/search?id=<first id>` | A1 to A6 on the detail | same |
| A9 | `/api/jobs/recommended?pageSize=10` | A1 to A6 on the guest feed | same. SKIPPED if the route returns no jobs. |
| A10 | `/api/jobs/pro?id=<id>` | Pro gate | status 401 |
| A11 | `/api/stats` | public stats | keys only from `jobsToday`, `updatedAt` and `newToday` (the last is #1148's count, present only with its flag on) |
| A12 | `/api/radar` | row 47 radar | every `topCompanies` list is empty, or holds only a mask label ("Company hidden", or the view's legacy "Verified Employer") |
| A13 | `/jobs` | page HTML | no `"applyUrl":"http…` and no non-empty `"companyDomain"` in the served HTML |

Expected now, and on every deploy: 24 PASS, 0 FAIL, 5 SKIPPED.

Run on 4 Dec 2026 against production (main at deploy time): **24 PASS, 0 FAIL, 5 SKIPPED, 8 GETs.**

## Manual (signed in: the owner only, never scripted)

Each manual step prints as `SKIPPED` in the script. Use your own Free and Pro accounts in a normal browser. Never paste tokens anywhere else.

| # | Account | Steps | Expected |
|---|---|---|---|
| M1 | Free | Open `/jobs`. In devtools, find the Network request `/api/jobs/search?...`, open its Response, and look at 20 jobs. | A job with a salary shows it in `salary`; a job without one has `salary: ""`. `company` is a mask label ("Company hidden"; the view's legacy "Verified Employer" is a mask too); `applyUrl` is "". |
| M2 | Free | Open a job that has no salary. | The salary row reads **Not disclosed**. |
| M3 | Pro | Repeat M1. | Real `company` and `companyId`; no `companyGroupId`; `applyUrl` filled. This is the positive control. |
| M4 | Pro | On `/jobs` (main feed, not Saved, Liked, Applied or Hidden), scroll 3 pages, then open a job and look at its Similar rail. | Every listed card shows an employer logo. No card shows a blank or initials-only logo for an employer with no logo source. (`logoDisplayPolicy.ts`: no source, or an image that failed to load, means the job is not listed.) Saved, Liked, Applied and Hidden still list everything. |
| M5 | any, desktop | Hide two jobs from the feed. Open the Hidden Jobs view, then click **Unhide** on one. | The hidden count badge reads 2, then 1. Each hidden job appears once. The unhidden job returns to the feed exactly once. Phones have no Hidden Jobs view (by design). |

Record for each run: date, deploy SHA, the script's summary line, and M1 to M5 pass or fail.

## Known findings this kit does NOT check (owner decisions pending, see `docs/privacy-smoke-checklist.md`)

F1, F2, F3 (narrowed guest counts by company, query or salary filter) and F5 (the ticker shows real companies). These are not regressions and are not built here.

## CI

`src/lib/__tests__/postDeployCheckKit.test.ts` runs the script against a local mock server:

- A clean site gives 0 FAIL and exit 0.
- A leaky site must FAIL on: identity, apply URL, salary, applicant string, a repeated id, the Pro gate, stats keys, radar names and page HTML. It exits 1.
- The leaked values never appear in the output.
- Any base URL other than production or localhost is refused.
