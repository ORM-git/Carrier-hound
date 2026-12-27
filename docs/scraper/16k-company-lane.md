# 16k-company scraper lane: status

**Sheet split** (owner's master sheet; 16,355 rows covering 16,199 companies):

| bucket | companies | lane status |
|---|---|---|
| supported_candidate | 176 | greenhouse, ashby or lever boards; wave-1 registry rows are in the backend lane (#993, #996) |
| unsupported_ats | 91 | adapters exist for breezy, personio, teamtailor and recruitee. #997 makes them honest, and #998 refreshes the evidence. Breezy and Teamtailor wait for real samples. zoho_recruit, keka and freshteam have no connector and need the owner's go-ahead. |
| custom_or_unknown | 14,016 | this doc |
| no URL | 1,916 | **needs owner-supplied URLs** (below) |

## custom_or_unknown: proven offline

All of the following is proven on SYNTHETIC fixtures only.

1. **Extraction contract (#991):** fixed-rule JSON-LD, sitemap and HTML strategies. Profile-gated, with robots and politeness planning, and no fabricated fields.
2. **Coverage across page families** (`scripts/scraper/custom_connector_scale/coverage_report.json`, counted from `extract_site` runs):
   - 15 sites in 5 families; 9 extracted, 13 jobs.
   - **JSON-LD:** 3/3 sites extracted, including salary, currency and location when stated. A broken JSON-LD block is skipped, not repaired.
   - **Plain HTML lists and WordPress-style plugin markup:** extract with declared selectors. Query-param pagination and a sitemap of job pages both work.
   - **Pages that only embed a client-side job widget or iframe:** yield nothing (2 of 3 hosted-platform sites). Only a page that states its jobs in HTML extracts.
   - **Empty pages, selector mismatches and robots-unreachable hosts:** `unsupported` with a named reason. An unprofiled site is never scraped.
   - **Known limit, reported and not patched:** #991's parser does not auto-close `<li>`/`<a>` the way browsers do. On unclosed markup the next item's text joins the title (fixture `maple`).
3. **Honesty:** every extracted row equals the hand-derived fields the page states.
   - Injecting a default location, currency, date or period fails the tests.
   - So does patching the connector's own row builder in memory.
4. **Discovery candidates** (`discovery.py`): ranked guesses per domain.
   - Order: the sheet's own careers URL, then robots/sitemap, then 7 common paths, then the `careers.`/`jobs.` subdomains.
   - Malformed, IP, third-party and duplicate domains are skipped with named reasons.
   - An independent guard rejects any candidate outside those fixed shapes.

## Discovery candidates over the 14,016 rows (counted, offline)

**Input:** the owner-supplied `custom_or_unknown` export (`company_name, url, row_number, ats_classification`; sha256 `6bcad63a…a332f615`).
- It was run through `discovery.py --sheet-csv`.
- The counts are in `scripts/scraper/custom_connector_scale/discovery_summary_sheet.json`.
- The per-domain list (~14 MB) is not committed; rerun the command to rebuild it.

| result | count |
|---|---|
| input rows | 14,016 |
| domains with candidates | **12,923** |
| skipped: `ats_found_previously` | 1,081 |
| skipped: `third_party_host` (LinkedIn, Wellfound, Crunchbase, Notion, Google Docs, Play Store…) | 12 |
| skipped: no_domain / invalid_host / ip_address / duplicate_domain | 0 / 0 / 0 / 0 |
| candidates generated | **156,300** (all pass the guard) |
| by tier: sheet_url / sitemap / common_path / subdomain | 4,381 / 38,769 / 87,434 / 25,716 |
| domains whose sheet URL already reads as careers (tier 0) | 4,381 |

**Kept domains, by the export's prior classification:**

| prior classification | domains |
|---|---|
| custom_no_ats_detected | 10,261 |
| not_crawled_fetch_error | 1,126 |
| not_crawled_http_* | 957 |
| not_crawled_robots_* | 436 |
| page_parse_error | 98 |
| ats_ambiguous | 45 |

The live run re-checks robots, so most of the 436 robots-blocked domains will likely end as `blocked_by_robots`.

**The export's own crawl found an ATS for 1,081 of these "custom" rows:**
- 642 on supported providers (ashby 393, greenhouse 139, lever 102, smartrecruiters 8);
- 132 on workday, which the planner bans;
- 307 tagged unsupported (keka 70, zoho_recruit 36, bamboohr 34, …).

Routing those rows to the ATS lanes is the owner's or the backend lane's call. This lane only excludes them.

## What the live run will measure (owner-run; plan in `custom-connector-live-run-plan.md`)

- **Discovery hit rate** per tier, and the share of domains with no findable careers page.
- **ATS redirect share:** how many "custom" companies actually sit on an ATS, which moves them out of this lane.
- **Real family mix:** JSON-LD present, server-rendered list, client-rendered widget, or empty.
- **429/robots refusal rates and real requests per domain**, which replace the plan's estimates.
- **Coverage on real pages.** This needs reviewed profiles first; no number exists until then.

## 1,916 rows with no URL

These rows have a company name but no website or ATS URL, so the pipeline buckets them `invalid_input: no url`. Discovery cannot generate candidates for them, and guessing a domain from a name would be fabrication.

**They need owner-supplied URLs** (a website or careers URL per row) before they can enter any lane. No work is planned for them in this lane until then.

## Not in this lane
- Registry, wave-1 and scheduled-config files (backend lane).
- Agent B's lane.
- The four vendor adapters' behavior (#997).
- The zoho_recruit, keka and freshteam connectors (owner go-ahead first).
