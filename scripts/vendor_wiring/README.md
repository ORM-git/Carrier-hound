# Vendor wiring (vendor-wiring-v1): breezy, personio, teamtailor, recruitee

Status: offline evidence plus wave-2 candidates, `enabled:false`. Nothing here is wired into ingestion. No vendor API or career
page was fetched; the vendor docs listed below were read as documentation only.

## Verdicts

| vendor | sheet companies | verdict | why |
|---|---|---|---|
| recruitee | 5 | **covers_with_glue** (`glue.ts honestRecruitee`) | The endpoint (`https://{company}.recruitee.com/api/offers/`), the absence of auth and the absence of pagination all match the [docs](https://docs.recruitee.com/reference/offers). However, the adapter reads top-level `location`/`city`/`country`/`country_code`, which the documented schema does not have; the docs put them in `locations[]`. It also never reads `salary{min,max,period,currency}`. On a documented posting it emits `location: "Unspecified"` for an Amsterdam job and `currency: "USD"` for a EUR salary. |
| personio | 8 | **covers_with_glue** (`glue.ts honestPersonio`) | The endpoint (`https://{company}.jobs.personio.de/xml`), elements, no auth and no pagination match the [docs](https://developer.personio.de/docs/retrieving-open-job-positions). The feed has no salary, yet the adapter emits `currency: "USD"` and `salary_period: "yearly"`. It writes `location: "Unspecified"` when `office` is absent, and derives seniority from the title although the feed states `seniority`. 3 of the 8 boards are on `.jobs.personio.com`, which the adapter reaches through its `.de → .com` fallback (one extra request). |
| breezy | 15 | **gap** | The adapter reads `https://{company}.breezy.hr/json`. That feed is **not** in Breezy's reachable official docs, which root an API at `https://api.breezy.hr/v3`, so its shape cannot be authored from documentation. Owner key needed: unknown. |
| teamtailor | 7 | **gap** | The adapter reads `https://{company}.teamtailor.com/jobs.rss`, which no reachable Teamtailor doc describes (`docs.teamtailor.com` renders only via JavaScript). Owner key needed: unknown. |

**All four adapters fill values the source never states, on every row:**
- `currency: "USD"` and `salary_period: "yearly"`, even with no salary;
- `location: "Unspecified"` when no location is stated;
- `seniority`, `category` and `job_type` inferred from title text;
- wall-clock `discovered_at`, `last_seen_at` and `verified_at`;
- Breezy also builds `https://{slug}.breezy.hr/p/{id}` when no URL is given.

`compat.ts` runs the existing adapters, unedited, on the fixtures and records every such value per row. The glue emits only `NormalizedJob` keys that the feed states, each with its feed path as evidence.

**Engine note:** `NormalizedJob` declares `location`, `remote` and `job_type` as required. Writing honest rows, which may lack them, needs the writer to accept an absent value. That is an owner decision; it is the same lesson as #991.

## Wave-2 candidates (`wave2_candidates.json`)

The candidates are built from the owner-supplied list (`supplied/company_list_2026-12-01.json`, 35 companies with Sheet rows). Every entry uses the scheduled planner's format `{id, name, type, target, enabled:false}`, plus `wave`, `verdict`, `glue`, `sheetRow` and `careersUrl`.

- **13 candidates:** personio 8 and recruitee 5.
- **22 excluded and named:** breezy 15 and teamtailor 7, each with reason `vendor verdict gap`.
- **Validation:** checked with the existing `validateBoardList`, loaded from `scripts/test-ingest-board-scale.ts` source so its suite does not run.
  - **0 structural errors.**
  - 13 "invalid ATS type": the scheduled allowlist is greenhouse, ashby and lever.
  - 5 "banned ATS": `recruitee` is explicitly banned. The commit that added the list scoped the batch to Greenhouse, Ashby and Lever and held Recruitee back "adapter exists".
  - 13 "not enabled": expected for candidates.
- **Applying any candidate first needs the owner to widen that allowlist.** The backend/publisher then applies entries. This module edits no scheduled, seed or registry file.

## Synthetic-fixture caveat

Every fixture is SYNTHETIC.
- `recruitee_offers.json` and `personio_feed.xml` use the documented field names, with made-up values.
- `breezy_adapter_interface.json` and `teamtailor_adapter_interface.rss` follow only the adapter code, because the feeds are undocumented. They show what the adapter would emit, not what the vendor sends.

No fixture proves the real feed's shape.

## Live smoke check per vendor (owner-run)

| vendor | what one bounded fetch should verify |
|---|---|
| recruitee | `/api/offers/` returns `offers[]` with `locations[]` and, where a company publishes it, `salary{}`. Confirm no top-level `location`/`city`/`country`, which is what makes the adapter emit `Unspecified`. |
| personio | `/xml` returns `workzag-jobs/position`. A `.com` board answers on `.com` after an empty `.de`. No salary element. |
| breezy | `/json` shape against the adapter's `BreezyJob` interface, and whether it requires auth. This is the evidence needed to lift the gap. |
| teamtailor | `jobs.rss` item elements (`tt:city`, `tt:country`, `link`, `pubDate`) and whether a key is needed. This is the evidence needed to lift the gap. |

## Run

```
npx tsx scripts/vendor_wiring/test-vendor-wiring.ts      # offline tests (fetch stubbed)
npx tsx scripts/vendor_wiring/wave2.ts                   # rebuild wave2_candidates.json from the supplied list
```
