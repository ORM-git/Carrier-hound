# Verify: row 13 (country options vs covered inventory)

No runtime change, no flag, no deploy, no dropdown or wording change. Gaps are reported, not fixed.

## The CI check
- `src/lib/__tests__/countryOptionsCoverage.test.ts` (vitest, runs in "Build, Lint & Test Suite").
- Surfaces compared, read from the source each run:
  - Onboarding picker (`SUPPORTED_COUNTRIES` plus `COUNTRY_CODE_TO_NAME`) and its popular row.
  - Filters dropdown (`JobFilterBar`, `PhoneVideoFilters`) and filters drawer pills (`AllFiltersDrawer`).
  - Settings preferences (`PreferencesSheet`).
- Covered list: the live column of `docs/country-coverage-matrix.md` (#1039, owner export of 2 Dec).
  - **PROPOSED threshold: 20 live jobs** (`PROPOSED_MIN_LIVE_JOBS`, owner to confirm).
- Today's gaps are pinned in `scripts/fixtures/country-options-known-gaps.json` (87 = 29 countries x 3 full pickers).
  - A NEW mismatch fails the check, and so does a FIXED gap, until the pin is updated with an owner decision.
  - The failure prints the full table.
- Table: `npx tsx scripts/check-country-options.ts` (country, name, offered on, covered, last known job count source).

## Gaps today (offered on every full picker, fewer than 20 live jobs)
AR 10, CR 19, EG 2, GE 5, HR 11, IS 1, KE 1, LK 3, LT 16, LV 12, MA 1, MT 4, MU 1, NA 5, NO 14, NZ 14, PA 3, PE 4,
PK 3, SA 11, SI 5, SK 4, TR 8, UA 4, UY 2, UZ 1, ZA 5, plus **NP and PR: offered but have no live row at all** in the matrix.
Covered but not offered: none (#1063 added every country with live jobs). Drawer pills and the popular row: all covered.

## Owner steps (SELECT only)
1. Run `docs/proposed/row13_country_live_counts.READONLY.sql`.
   - Query A refreshes the matrix: `npx tsx scripts/country-coverage-matrix.ts --out docs/country-coverage-matrix.md --live <csv>`.
   - Query B lists every offered country with `meets_proposed_threshold`.
   - PASS: all true. FAIL: each false row is an offered country with too little inventory. Expect the 29 above, give or take inventory changes since 2 Dec.
2. After refreshing the matrix, rerun the test. If it fails, the printed NEW/GONE lists are the change since 2 Dec.

Live GET check: not applicable (the options are static source; nothing to deploy).
