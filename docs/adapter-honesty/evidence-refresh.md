# Adapter honesty: post-#997 evidence refresh

This page restates #994's vendor-compatibility evidence against the adapter behavior in #997, which supersedes it. #994 is still an open PR, so its files (`scripts/vendor_wiring/*`) are not edited here. Its fixtures were copied byte-for-byte into `scripts/fixtures/adapter_honesty_refresh/`.

- **Target:** #997's review head `319d12080ab221ae010387702d693dbc534cf422`. #997 was not merged when this page was written.
- **Base of #997:** `origin/main` @ `6673528feaff835f8c580455e764189f662dd81f`.
- **Fixtures:** all SYNTHETIC. No vendor API or career page was fetched.
- **Test:** `npx tsx scripts/test-adapter-honesty-refresh.ts`, offline with `fetch` stubbed.

## 1. Per-vendor evidence on #994's own fixtures

"Before" is the base adapter (`6673528f`); "after" is #997. Both columns come from the same fixture and the same stubbed fetch. Bookkeeping keys (`discovered_at`, `last_seen_at`, `verified`, `verified_at`, `is_active`) are left out.

| vendor / row | #994 finding (before) | after #997 |
|---|---|---|
| recruitee `acme-1001` (documented: Amsterdam/NL, EUR 60–80k/year, `fulltime_permanent`) | location **"Unspecified"** (contradicts the feed), currency **"USD"** (contradicts EUR), salary_min/max/country_code dropped, seniority "unknown", job_type "job", category "engineering" | location "Amsterdam", country_code "NL", EUR 60000–80000, salary_period "yearly" (`salary_period_stated`), job_type "full-time", remote_scope "onsite"; no seniority or category |
| recruitee `acme-1002` (remote, no locations, `salary: null`) | "Unspecified", USD/yearly, seniority "unknown" | remote true / "remote"; **no location, currency, salary_period or seniority** |
| recruitee `acme-1003` (Berlin + Munich, DE) | "Unspecified", USD/yearly, seniority **"lead"** inferred from "Account Manager", country_code dropped | location "Berlin; Munich", country_code "DE"; no currency, period or seniority |
| personio `acme-2001` (office Berlin, permanent full-time, seniority `experienced`) | USD/yearly, seniority "unknown", country_code "DE" inferred from the city, category "devops" | location "Berlin", job_type "full-time"; **no currency, period, seniority or country_code** |
| personio `acme-2002` (no office, intern, `student`, part-time) | location **"Unspecified"**, USD/yearly, category "marketing" | job_type "internship", seniority "entry" (stated `student`); **no location, currency or period** |
| breezy `b1` (adapter-interface shape, Austin/TX/US, Full-Time) | USD/yearly, seniority **"lead"** inferred from "Customer Success Lead", job_type "job" | location "Austin, TX, United States", country_code "US", remote false / "onsite", job_type "full-time"; no currency, period or seniority |
| breezy `b2` (no `url`) | row emitted with a **built** URL `https://acme.breezy.hr/p/b2` | **no row** |
| teamtailor `301` (Stockholm/Sweden, no `tt:status`) | USD/yearly, remote false / "onsite", job_type "job", seniority "unknown", category "sales" | location "Stockholm, Sweden", country_code "SE"; **no remote, currency, period, job_type or seniority** |
| teamtailor `302` (title + link only) | "Unspecified", USD/yearly, seniority "unknown" | title and URL only |

#997's own minimal and full fixtures are checked in the same test. They give the same picture: every minimal row has no `currency`, `salary_period`, `location`, `seniority`, `job_type`, `remote` or `category`.

**Test-harness note:** #994's `compat.ts` serves `breezy_adapter_interface.json` unwrapped from `.jobs`, because the adapter reads a bare array. The refresh test does the same. Served as-is, the file gives 0 rows on both base and #997.

## 2. Recruitee: documented schema

- **Source:** [Recruitee Careers Site API, offers](https://docs.recruitee.com/reference/offers), `GET https://{company}.recruitee.com/api/offers/`. No auth is described and there is no pagination.
- **What the adapter reads:** exactly `RECRUITEE_FIELDS_READ`, which is `id`, `title`, `careers_url`, `description`, `published_at`, `remote`, `on_site`, `hybrid`, `locations[]` (`name`, `city`, `country`, `country_code`), `salary` (`min`, `max`, `period`, `currency`) and `employment_type_code`.
- **Undocumented top-level `location`/`city`/`country`/`country_code`:** #997's `recruitee_undocumented.json` gives a row with no `location`, `country_code` or `seniority`.
- **Not mapped:** `experience_code`, because its value list was not in the docs read. `department` has no `NormalizedJob` key.
- **Gap in #997's AST guard:** it only sees reads written as `j.<field>`. A cast read such as `(j as any).city` gets past it. The fixture check catches that case: refresh test 4 re-adds three such reads (`city`, `location`, `country_code`), and all three fail. This PR reports the gap and does not patch #997.

## 3. Validator (`scripts/test-ingest-board-scale.ts`, #997)

| ATS | result | reason string |
|---|---|---|
| greenhouse, ashby, lever | accepted | (unchanged) |
| recruitee, personio | accepted **only as `enabled:false`** (`GATED_ATS`) | an `enabled:true` recruitee entry is rejected |
| breezy | rejected (`PENDING_ATS`) | "awaiting a real redacted feed sample (its /json feed is not in the vendor docs)" |
| teamtailor | rejected (`PENDING_ATS`) | "awaiting a real redacted feed sample (its jobs.rss feed is not in the vendor docs)" |
| zoho_recruit, keka, freshteam | rejected (`PENDING_ATS`) | "no connector yet (future work)" |
| workday, linkedin, indeed, glassdoor, smartrecruiters, workable | banned | (unchanged) |

## 4. #994 claims that no longer hold once #997 lands

- **README "All four adapters fill values the source never states, on every row":** no longer true. Section 1 above is the replacement.
- **README and wave-2 "13 invalid ATS type / 5 banned ATS":** recruitee and personio now pass validation as `enabled:false`. Only the `notEnabled` count would remain.
- **`expected.json` `adapterFindings`:** every listed fabricated or contradicting value is now absent or matches the feed. The `droppedStated` values (NL/DE codes, the EUR salary) are now emitted.
- **Verdicts:** recruitee and personio still read `covers_with_glue`. Since #997 the adapters emit the same stated fields as #994's glue, plus the stated `job_type`/`remote_scope`/`seniority` mappings. A "covers" verdict is #994's to update. Breezy and Teamtailor stay `gap`, blocked on real samples.

## 5. Honesty proof on #997's head: commands and results

Run on Windows with Node v22.23.4, tsx, and Python from PATH. `node_modules` is a junction to the main checkout's install.

| command | result |
|---|---|
| `npx tsx scripts/test-adapter-honesty-refresh.ts` (new) | **10 passed, 0 failed** |
| same, with the four adapters temporarily reverted to `6673528f` (restored afterwards) | 3 passed, **7 failed**. The test does tell the two versions apart. |
| `npx tsx scripts/test-adapter-honesty.ts` (#997) | 10 passed, 0 failed, including `3 greenhouse/ashby/lever outputs are byte-identical to the base snapshot` |
| `npx tsx scripts/test-ingest-board-scale.ts` (validator) | 28 passed, 0 failed |
| `npx tsx scripts/test-ats-adapters.ts` | 93 passed, 0 failed |
| `npx tsx scripts/test-employment-type-ingestion.ts` | 60 checks passed |
| `python -m pytest -q scripts/scraper/ -p no:cacheprovider` | see the PR description |

**Byte-identical proof for greenhouse, ashby and lever:**
- The snapshot `scripts/fixtures/adapter_honesty/gh_ashby_lever_snapshot.json` was captured in #997 commit `e9f3b265`, before any adapter edit. Its sha256 is `474c53cb31cd874db9b12f9cd818c9431fef3049b96e6351f634550c0cf36ae5`.
- Input fixtures (sha256):
  - `greenhouse-response.json`: `6d759c4ed6924c1255a22e1d6895e05ad4350d38c6923158f677f45e80735481`
  - `lever-response.json`: `205063a58ee61ad4e26e9d4852b0aca65d6d5233ffb64cc14fa94760a79aafbc`
  - `ashby-response.json`: `f3da86f5525fc3fff99ec2e6657c93cd9486d434e43917d42474c01be4562ce5`
- `git diff 6673528f 319d1208` is empty for `scripts/adapters/{greenhouse,ashby,lever}.ts` and `scripts/utils/`.

**Mutation checks (refresh test 3 and 4):**
- **Fabricated defaults:** 16 of 16 mutants fail. Each of the four adapters is given each of `row.currency ??= 'USD'`, `row.salary_period ??= 'yearly'`, `row.location ??= 'Unspecified'` and `row.seniority ??= 'unknown'`.
- **Undocumented Recruitee reads:** 3 of 3 mutants fail.
- **Baseline first:** the unmutated adapters must pass before any mutant counts as caught.
- **Cleanup:** mutant files are deleted after each run, and test 6 asserts none remain.

**Negative control (refresh test 5):**
- **What it bars:** a TypeScript-AST scan finds no network import, `require` or direct `fetch()`/`https.*` call in the new test file or the four adapters.
- **Scanner probe:** the scanner itself is checked first, with five probes that must all be caught, and a stub assignment that must not be counted as a call.
- **Fetch stub guard:** during the fixture runs, every non-robots request must go to the vendor's own host.
