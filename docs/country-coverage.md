# Country coverage by source (86-list row 13)

Status: **PARTIAL**. Per-country totals below are from the owner's live export of 2 Dec 2026 (the same input as
`docs/country-coverage-matrix.md`). Which sources cover each country is **not yet captured live**: the owner runs
`docs/proposed/row13_source_country_inventory.READONLY.sql` (query B) or `scripts/source-country-inventory.ts --markdown`
and replaces the "Sources" column. Nothing here is a claim about 252 countries; only countries with job rows are listed.

## How to refresh (read-only)

- Script, needs the service key already in the shell: `npx tsx scripts/source-country-inventory.ts --markdown`
  - Reads `jobs_public` (`source_type`, `country_code`) page by page; prints counts only.
  - `jobs_public` exposes `source_type` (ats, aggregator, jobspy), not the per-board `source`.
- SQL editor: `docs/proposed/row13_source_country_inventory.READONLY.sql`. PRE-CHECK first, then A (source_type x country),
  B (board source x country, jobspy hidden), C (offered countries with zero visible jobs).
- Unit test: `src/lib/__tests__/sourceCountryInventory.test.ts` (mocked client; pins the SQL VALUES list to `SUPPORTED_COUNTRIES`).

## Countries with active jobs (2 Dec export)

"Live sources" is `count(DISTINCT source)` from the export. NULL = jobs with no `country_code`.

| Code | Live jobs | Live sources | Sources |
|---|---|---|---|
| US | 13194 | 14 | pending (query B) |
| NULL | 6402 | 14 | pending (query B) |
| IN | 3041 | 11 | pending (query B) |
| GB | 2346 | 10 | pending (query B) |
| DE | 1781 | 10 | pending (query B) |
| FR | 1217 | 8 | pending (query B) |
| CA | 1200 | 10 | pending (query B) |
| NL | 552 | 9 | pending (query B) |
| JP | 541 | 8 | pending (query B) |
| IE | 502 | 8 | pending (query B) |
| SG | 451 | 7 | pending (query B) |
| ES | 404 | 8 | pending (query B) |
| AU | 384 | 9 | pending (query B) |
| BR | 340 | 8 | pending (query B) |
| MX | 287 | 6 | pending (query B) |
| PL | 178 | 7 | pending (query B) |
| IL | 138 | 5 | pending (query B) |
| SE | 130 | 4 | pending (query B) |
| IT | 128 | 5 | pending (query B) |
| KR | 120 | 6 | pending (query B) |
| CH | 102 | 5 | pending (query B) |
| PT | 100 | 4 | pending (query B) |
| FI | 98 | 4 | pending (query B) |
| PH | 80 | 5 | pending (query B) |
| HU | 71 | 4 | pending (query B) |
| AE | 67 | 3 | pending (query B) |
| VN | 63 | 2 | pending (query B) |
| BE | 61 | 5 | pending (query B) |
| RS | 60 | 3 | pending (query B) |
| CO | 58 | 4 | pending (query B) |
| RO | 55 | 4 | pending (query B) |
| BG | 53 | 4 | pending (query B) |
| CN | 53 | 2 | pending (query B) |
| DK | 52 | 3 | pending (query B) |
| AT | 43 | 4 | pending (query B) |
| TW | 42 | 3 | pending (query B) |
| TH | 41 | 4 | pending (query B) |
| EE | 37 | 2 | pending (query B) |
| CL | 34 | 4 | pending (query B) |
| GR | 32 | 1 | pending (query B) |
| MY | 32 | 4 | pending (query B) |
| CY | 29 | 1 | pending (query B) |
| CZ | 27 | 5 | pending (query B) |
| LU | 22 | 2 | pending (query B) |
| ID | 21 | 4 | pending (query B) |
| CR | 19 | 4 | pending (query B) |
| LT | 16 | 2 | pending (query B) |
| NO | 14 | 2 | pending (query B) |
| NZ | 14 | 4 | pending (query B) |
| LV | 12 | 1 | pending (query B) |
| HR | 11 | 2 | pending (query B) |
| SA | 11 | 3 | pending (query B) |
| AR | 10 | 3 | pending (query B) |
| TR | 8 | 4 | pending (query B) |
| GE | 5 | 2 | pending (query B) |
| NA | 5 | 1 | pending (query B) |
| SI | 5 | 2 | pending (query B) |
| ZA | 5 | 3 | pending (query B) |
| MT | 4 | 1 | pending (query B) |
| PE | 4 | 3 | pending (query B) |
| SK | 4 | 1 | pending (query B) |
| UA | 4 | 3 | pending (query B) |
| LK | 3 | 2 | pending (query B) |
| PA | 3 | 2 | pending (query B) |
| PK | 3 | 1 | pending (query B) |
| EG | 2 | 2 | pending (query B) |
| UY | 2 | 2 | pending (query B) |
| IS | 1 | 1 | pending (query B) |
| KE | 1 | 1 | pending (query B) |
| MA | 1 | 1 | pending (query B) |
| MU | 1 | 1 | pending (query B) |
| UZ | 1 | 1 | pending (query B) |

## Offered countries with zero jobs (2 Dec export)

NP, PR. These are in `SUPPORTED_COUNTRIES` with no live row. Query C re-checks this live.
Whether to keep or drop them is an owner decision (see PR #1153); this doc does not change the dropdown.
