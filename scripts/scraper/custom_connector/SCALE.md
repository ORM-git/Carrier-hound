# Custom connector: discovery-crawl scale note (custom-connector-v1)

Status: design note for the 14,016 `custom_or_unknown` sites. Nothing here is wired or enabled, and no site has been fetched.
**Every number below is an estimate from assumptions stated next to it, not a measurement.**

## Where the connector sits in the crawl

1. **Find the careers page.** This is the existing offline lane: #882 intake and ATS detection, #890 `ats_discovery.py`
   (discovery from supplied pages plus a dry-run fetch planner), and #944 (career-page discovery from homepage snapshots,
   an open Draft). A site whose careers page is on a supported ATS leaves this connector's lane.
2. **Profile the site.** A `custom-connector-v1` profile declares the origin, start URLs, pagination, and which of the
   three strategies apply, with their selectors. A site with no profile is `unsupported`; it is never best-guess scraped.
   Profiles are authored and reviewed per site. Coverage grows with reviewed profiles, not with crawl speed.
3. **Plan.** `plan()` turns a profile, its robots.txt and target URLs into data the engine would follow: allowed fetches
   with offsets, blocked URLs with the robots rule or off-origin reason, and deferrals past the per-run cap.
4. **Extract.** `extract_site()` reads only pages the plan allowed, in strategy priority order.

The planner contracts of #890 (`plan_fetches`, `PLAN_CATEGORIES`, per-host spacing, global request cap) and #937
(`ingest_scale_plan.py`: `DEFAULT_POLICY`, shards of 50, `RETRY_POLICY` from #933) are referenced here, not edited.

## Per-host politeness (what the plan guarantees)

- **Robots per RFC 9309:** our token's group if present, else `*`. A 4xx robots response other than 429 means no restrictions; 429, 5xx or
  unreachable means disallow all. Disallowed paths get no fetch entry.
- **Interval:** max(5 s default, robots `Crawl-delay`, profile override). The profile can only make it longer.
  - #890's planner defers an origin whose crawl-delay is above its spacing.
  - This connector instead lengthens that host's interval.
  - The engine wiring must pick one rule per host. Lengthening is the gentler choice for the site and the slower one for us.
- **Request cap:** at most 50 requests per site per run (the profile may set fewer). The rest is deferred to the next run.
- **Identity:** one identifiable user-agent (`CareerMonkeBot/1.0 …`). The owner sets the contact URL before any live use.
- **Conditional GET:** sent only when the profile declares etag and a prior validator exists. Row 81's planner (#982)
  decides eligibility per provider.

## Ordering, retry and cooldown (proposal for the wiring)

- **Order:** hosts are sorted by profile key and sharded like #937 (50 per shard). Hosts run in parallel; requests to one
  host run serially at the planned interval.
- **Retry:**
  - 429 and 503 honor `Retry-After`, then back off exponentially. The 429 cooldown already exists for the Workday adapter
    and is reused by reference.
  - 404 on a job URL ends that URL.
  - A failed run never expires jobs (row 80's guarded expiry stays the only expiry path).
- **Cooldown:** after two consecutive 429s, a host is skipped for the rest of the run and marked `deferred`.

## Throughput estimate (assumptions in brackets)

| quantity | estimate |
|---|---|
| sites with a reviewed profile | **unknown today: 0** (profiles not yet authored) |
| requests per JSON-LD or HTML site | ~4 [robots + 1–3 listing pages] |
| requests per sitemap site | ~4 + detail pages, capped at 50 |
| time per 4-request site | ~19 s [3 intervals × 5 s + ~1 s per response] |
| full pass, 14,016 sites, 20 hosts in parallel | ~3.7 h [14,016 × 19 s ÷ 20] if every site were a 4-request site |
| full pass, worst case (every site at the 50-request cap) | ~41 h [50 × 6 s per site; real sites vary] |

The real limit is profile authoring and review, not request rate. Until profiles exist, those 14,016 sites cost only the
discovery step and stay `unsupported`.

## What is owner-gated

Enabling `CUSTOM_CONNECTOR_ENABLED`, any live fetch, the contact URL in the user-agent, wiring into the engine, and
reviewing each site profile.
