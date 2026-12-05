# Guest field-leak audit (SEC-TASK 5, report only)

- **Tool:** `python -m scripts.analysis.sec_guest_leak`, or `--json`. It is static and offline.
- **Tests:** `scripts/scraper/test_sec_guest_leak.py`, run against the doubles in `scripts/fixtures/sec_guest_shapes.json`. CI runs them in its existing pytest step.
- **Snapshot:** main `acf6eb82`, 3 Dec 2026.

## Method
- **Routes covered:** every `src/app/api/**` route and `netlify/functions/*` handler that reads `jobs`, `jobs_public`, `job_descriptions` or `companies` and does not reject anonymous callers. `jobs/search`, `jobs/recommended` and the Netlify `jobs-search` are always included: they serve guests and only use auth to decide the tier.
- **Objects audited:** in those routes, every job-shaped object literal (a `title` key plus `id`, `company` or `location`), and every aggregate object with a company-name key, such as radar's `topCompanies`.
- **Branch logic:** conditions are evaluated for a **guest** in three-valued logic: `isPro`, `userId`, `isSignedIn` and `isAuthenticated` are false; anything else is unknown.
  - `c ? a : b` and `...(c ? {..} : {..})` follow the guest branch. When the condition is unknown, both branches count.
  - `if (c) {..}` blocks that a guest never enters are skipped (the Pro-only `return`).
  - After an `if (guest) { …; return … }`, the rest of the function is skipped (stats' anonymous early return).
  - Local `const x = …` values are substituted one level deep.
- **Results:** a value is *masked* when it is a constant mask: `""`, `null`, `[]`, `false`, `"Verified Employer"` or `f("")`. Otherwise it is *exposed*. Exposed fields outside the guest set are **flagged**.
- **Guest set:** title, location and logo fields, plus non-identifying listing metadata: id, category and role category, the remote fields, country, job type, dates, status/expired, `directSource`, `scoreRevision`, `applyDestination`, the opaque `companyGroupId`, and `tierProvenance`.

## Result

| route | flagged for guests | verdict after reading the code |
|---|---|---|
| `/api/jobs/search`, `netlify:jobs-search` | `top_keywords` | **OK.** Non-Pro keywords are rebuilt from the title only (`extractTopKeywords(title, null, null)`). The stored keywords, which are derived from the locked description, are Pro-only. |
| `/api/jobs/recommended` | none | **OK.** Company, apply URL, description, skills, logos and salary are all masked for guests. Salary is masked for guests only; signed-in Free users see it (owner policy owner-2026-12-01-row49-row50). |
| `/api/stats`, `netlify:stats` | none | **OK.** Anonymous callers get only `jobsToday` and `updatedAt`. |
| `/api/radar` | `topCompanies` (and the internal `companies` set) | **Company names reach guests.** Each city, country and the worldwide bucket includes up to 5 `topCompanies` names. The cache is `public, s-maxage=300`. `/api/radar` belongs to #1047, so it is not touched here. |
| `/api/ticker`, `netlify:ticker` | `company` (also `company_id`, `cleanCompany` and `rawTimestamp`, from an internal candidate object) | **Company names reach guests.** The response items are `{company, title, posted_at, logo_url}`. `company_id` and `rawTimestamp` are **not** in the response: they sit on an internal candidate object the static scan cannot tell apart from it. |
| `/api/jobs/suggest`, `/api/health/ready` | none | **OK.** These return titles or ids only. |

**Why it matters.** `jobs/search` masks the company as "Verified Employer" for guests and Free users. The ticker, though, sends `company` + `title` + `posted_at` to anyone, and radar sends company names per city. A guest could match those against search results by title and date, and so de-mask some listings. This may be intended, since both are public landing widgets. It is listed as an **owner question**, not fixed.

## Limits
- This is regex and brace matching, not a TS parser.
  - It misses fields added after the literal (`obj.x = …`) and fields built by helpers in other files.
  - It cannot tell response objects from internal ones (the ticker candidates).
- An unknown condition counts as exposed. That is conservative: it over-reports rather than under-reports.
- SEC-1 (`docs/security-route-matrix.md`) lists which columns each route *reads*. This audit covers which fields a guest *receives*.
