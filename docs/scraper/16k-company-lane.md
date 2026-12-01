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
   - Subdomains are guessed only on the registrable root.
     - A site already on `careers.x` gets only `jobs.x`.
     - A site on any other subdomain, including HR-platform tenants, gets no subdomain guesses.
     - A URL another domain already holds is dropped, and ranks are renumbered.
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
| candidates after the subdomain fix and dedupe | **156,149** (was 156,300; all pass the stricter guard; no URL appears under two domains) |
| by tier: sheet_url / sitemap / common_path / subdomain | 4,381 / 38,769 / 87,434 / 25,565 |
| domains whose sheet URL already reads as careers (tier 0) | 4,381 |

**Subdomain fix, before → after** (`scripts/scraper/custom_connector_scale/discovery_before_after.json`). Only the subdomain tier changed:

| change | candidates |
|---|---|
| removed: nested guess under the site's own `careers.`/`jobs.` host (e.g. `jobs.careers.x.com`) | −129 |
| removed: guess under a non-root subdomain (e.g. `careers.app.x.ai`, or `careers.<platform>` for platform tenants) | −149 |
| removed: URL already held by an earlier domain | −1 |
| added: sibling guess for a `careers.`/`jobs.` host (`careers.x.com` → `jobs.x.com`) | +128 |

- Subdomain guesses are suppressed for 129 domains already on their own careers host and for 75 domains on a non-root subdomain.
- The stricter guard rejects 278 of the old candidates.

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

## The 1,081 rows the export's crawl found on an ATS

**642 supported** (ashby 393, greenhouse 139, lever 102, smartrecruiters 8) are routed into DRAFT manifests. Schema: `ats-routing-manifest-schema.md`; files: `scripts/scraper/custom_connector_scale/routing/`.

| manifest | entries | state |
|---|---|---|
| ashby | 365 | unresolved, `enabled:false` |
| greenhouse | 126 | unresolved, `enabled:false` |
| lever | 100 | unresolved, `enabled:false` |
| smartrecruiters | 8 | unresolved, `enabled:false`; the TS planner bans smartrecruiters, so the owner picks the pipeline |
| excluded `already_routed` | 43 | same company (normalized name) and vendor already in the registry, scheduled or seed config. Each names the matched id; a name match, so review it. |
| **total** | **642** | |

**No entry has a board token yet.** The export states the vendor and the company's own URL, never the board. The repo's ATS datasets (`ats-candidates*.json`) match none of the 599 by name and vendor. A token guessed from a company name would be fabricated, so every target stays `null` until the owner's run resolves it.

**Out of scope, counted only:**
- Workday: **132** (the backend lane owns Workday).
- Unsupported: **307** (keka 70, zoho_recruit 36, bamboohr 34, gem 23, rippling 23, workable 23, jazzhr 13, oracle 13, breezy 11, successfactors 8, teamtailor 8, greenhouse-tagged-unsupported 7, personio 7, icims 6, recruitee 6, eightfold 5, careers_page 3, freshteam 3, pinpoint 3, homerun 2, taleo 2, jobvite 1).
  - **Triaged:** keka 70, zoho_recruit 36, bamboohr 34, gem 23, personio 7 and recruitee 6 (176 rows) are now in DRAFT manifests. The other 131 rows are excluded with named blockers. See `unsupported-vendor-triage.md`; samples to unblock breezy and teamtailor are in `ats-sample-request.md`.
- The 12,923 kept domains are split into 259 DRAFT crawl shards, with a checkpoint/failure ledger: `crawl-shard-plan.md`.

### What the owner runs to execute a manifest (when he chooses; nothing here does it)

1. **Fetch (live, owner-run).** For each entry, fetch `stated_url` once with the project's polite fetcher: robots first, 5 s per host.
   - Save one record per row as `pages.json`: `[{source_row, final_url, http_status, redirect_chain, html}]`.
   - 599 pages is about 1,200 requests and about 4 min at 20 hosts in parallel _(agent estimate)_.
2. **Discover (offline):**
   ```
   python -m scripts.scraper.ats_discovery discover --pages pages.json --out discovery.json
   ```
3. **Resolve (offline).** Run once per vendor file; the output must be outside `data/`, `scripts/config/` and `.github/`:
   ```
   python -m scripts.scraper.custom_connector_scale.routing resolve --manifest scripts/scraper/custom_connector_scale/routing/ashby.json --discovery discovery.json --out resolved_ashby.json
   ```
4. **Validate (offline):**
   ```
   python -m scripts.scraper.custom_connector_scale.routing validate --manifest resolved_ashby.json --sheet-csv <export>
   ```
5. **Review.** Look at `resolved_unverified` entries, especially `linked_only: true`, and at every `vendor_mismatch`.
6. **Hand over (backend lane).** The backend lane moves the reviewed `planner_entry` objects, all still `enabled:false`, into its own files in its own PR.
   - `npx tsx scripts/test-ingest-board-scale.ts` validates them.
   - Board verification (`verified_board_pipeline` or `board_verify`) and activation stay the owner's.

## Left for the owner's live run (re-verified 2026-12-01, offline)

Re-checked against the committed files on this branch. No URL was fetched.

| item | state on disk | what resolves it |
|---|---|---|
| recruitee rows **6491** "Homepage", **6492** "Homepage (2)", **7396** "Job list" | `routing/unsupported/recruitee.json`: each `unresolved`, `target: null`, `enabled: false`; export names kept verbatim | the owner's live run captures each careers page or recruitee board; its stated organization name resolves the row (owner decision, 2026-12-01). No planner entry is handed over before that. |
| **12,923** custom_or_unknown domains | `crawl_shards/shards.jsonl`: **259** shards, 12,923 unique domains, every shard `enabled: false`, sha256 `28f895f1…e3a5c` (unchanged) | the owner's discovery crawl, run per `crawl-shard-plan.md` and `custom-connector-live-run-plan.md` |

Not in this list: row 2527 is resolved from its stated text (`dss⁺ Consulting`), and rows 5551/5552 ("Full Creative") are both kept per the owner's decision. See `unsupported-vendor-triage.md`.

## Standing state: what waits on the owner (2026-12-01 evening, offline)

| waits on the owner | state on disk | what unblocks it |
|---|---|---|
| **Live run** for recruitee rows 6491, 6492 and 7396, and the 12,923-domain crawl (259 shards) | see the section above (re-verified, unchanged) | the owner's live run |
| **breezy / teamtailor** (11 + 8 export rows) | adapters exist; rows excluded as `sample_blocked` | a real redacted board sample each (`ats-sample-request.md`) |
| **Workable ban** (23 export rows) | `scripts/adapters/workable.ts` exists; main's `scripts/test-ingest-board-scale.ts` lists workable in `BANNED_ATS` | the owner's decision to lift or keep the ban |
| **Wave 3 publish** (44 boards) | offline-ready and unpublished, per the owner's 1 Dec recap; nothing for it is committed in this lane | the owner's publish decision |
| ~~The owner export CSV~~ | **supplied 2026-12-01** (sha256 `6bcad63a…a332f615` verified). It is read in place and never committed. | done; the bamboohr rows below were built from it |

### Manifest extension for newly wired vendors

**bamboohr: 34 DRAFT rows built** in `routing/unsupported/bamboohr.json`.
- Built from the owner export, which was supplied and its sha256 verified. Each row's company name, stated URL and vendor tag are copied verbatim.
- Every entry is `unresolved`, with `target: null`, `planner_entry: null` and `enabled: false`. recruitee.json and personio.json are byte-identical after the rebuild.
- `triage validate --sheet-csv <export>` passes for all three manifests.
- **Still owner/other-lane gated:** the adapter's fixes are in open #1016, and main's planner validator allows only greenhouse/ashby/lever. ats_detect lists bamboohr as unsupported, so no target resolves.

**keka, zoho_recruit, gem: 70 + 36 + 23 DRAFT rows built** in `routing/unsupported/{keka,zoho_recruit,gem}.json`.
- #1012 merged their adapters to main (`372bea9f`), after the owner's 20:36 go-ahead (flags OFF).
- Same format and checks as bamboohr: verbatim from the export, `unresolved`, target null, `enabled: false`, no duplicate names.
- gem's board-token extraction is still in open #1013.

**The remaining wiring vendors: pending-adapter.** As of main `372bea9f`: #991, #999 and #1012 have merged, while #1005, #1007, #1013, #1014, #1016, #1017 and #1019 are still open.

| vendor | export rows | state | builds when |
|---|---|---|---|
| jazzhr | 13 | **pending-adapter** | #1014 merges |
| rippling | 23 | **pending-adapter** | #1017 merges |
| oracle / eightfold | 13 / 5 | **pending-adapter** | #1019 merges |

`triage.py`'s `BLOCKERS` now carries these `pending_adapter` labels. When a vendor's adapter merges, it moves to `ROUTED_VENDORS`, and the build reruns from the export.

freshteam (3 rows) stays `go_ahead_gated`, because the 20:36 go-ahead did not name it.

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
