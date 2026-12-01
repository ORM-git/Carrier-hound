# Custom connector: live-run plan for the 14,016 custom_or_unknown companies

**Status:** plan only. Nothing here has run. No URL has been fetched, and no flag, profile or cron exists for this run.

**Every number marked _(est.)_ is an agent estimate from the assumption stated beside it, not a measurement.** The run itself replaces them.

Politeness rules come from #991's connector. They are referenced here, not changed:
- robots.txt per RFC 9309;
- a 5 s minimum interval per host, raised by `Crawl-delay`;
- at most 50 requests per site per run;
- one identifiable user-agent, whose contact URL the owner sets.

## Phase 1: discovery (find the careers page)

**Input:** `discovery_candidates.jsonl` from `python -m scripts.scraper.custom_connector_scale.discovery` (see the lane doc). Each domain has up to 13 ranked candidates.

**Per domain:**
1. Fetch `/robots.txt` first.
   - A `Sitemap:` line adds that sitemap to the queue.
   - Disallowed candidates are marked `blocked_by_robots` and never fetched.
2. Try the candidates in rank order, one request at a time, at the host interval.
3. **Stop the domain at the first hit.** A hit is a 200 HTML page whose text or links read as a careers page, or a redirect to a known ATS host.
   - A redirect to an ATS (detected by `ats_detect.detect_ats`) moves the company out of the custom lane, into supported_candidate or unsupported_ats.
4. Record exactly one outcome per domain:
   - `careers_found`, with the URL and the tier that hit;
   - `ats_redirect`;
   - `no_careers_found`;
   - `unreachable`;
   - `blocked_by_robots`;
   - `deferred`.

**Retry and failure handling:**

| event | handling |
|---|---|
| 404 or 410 | the candidate ends; move to the next candidate |
| 429 or 503 | honor `Retry-After`, then back off exponentially (base 5 s _(est.)_, at most 2 retries). **Two consecutive 429s skip the domain for this run and mark it `deferred`.** |
| timeout | 10 s connect+read _(est.)_, one retry; a second timeout marks the domain `unreachable` |
| DNS failure or TLS error | the domain is `unreachable`, with no retry in-run. Subdomain candidates still run, because they resolve separately. |
| redirect | follow up to 3 hops _(est.)_ within the same registrable domain. An off-domain hop is recorded and goes to the ATS-detection check; it is not crawled. |
| robots 429, 5xx or unreachable | disallow all for that host (per #991); the domain is `blocked_by_robots` |
| a non-HTML 200 (PDF, image) | not a hit; next candidate |

**Batches (est.):**
1. **Pilot:** 100 domains in 2 shards of 50, the #937 shard size. This measures hit rate per tier, the 429 rate and the mean requests per domain before anything larger runs.
2. **Wave 1:** 1,000 domains (20 shards), after the owner reviews the pilot numbers.
3. **Waves 2+:** the remaining ~11,800 of the 12,923 domains with candidates, in waves of 2,000. Each wave starts only after the previous wave's summary is reviewed.

Shards run in parallel across hosts. Requests to one registrable domain always run serially.

**Throughput (est.):**

| quantity | estimate | assumption |
|---|---|---|
| requests per domain | ~5 _(est.)_ | robots + sitemap.xml + ~3 paths before a hit or exhaustion; the worst case is 13 + 1 |
| time per domain | ~27 s _(est.)_ | 5 requests: 4 intervals × 5 s, plus ~1.5 s per response |
| hosts in parallel | 20 _(est.)_ | the same figure as #991 `SCALE.md` |
| full discovery pass | ~4.8 h _(est.)_ | 12,923 domains with candidates (counted) × 27 s ÷ 20 |
| worst-case pass | ~14 h _(est.)_ | every domain exhausts all its candidates, at most 13 requests (~80 s: 12 × 5 s + 13 × ~1.5 s) |
| total requests | ~65,000 _(est.)_ | 12,923 × 5; the counted upper bound is 156,149, because `/robots.txt` is itself a candidate |
| ATS routing fetch (separate) | ~1,200 requests, ~4 min _(est.)_ | 599 manifest URLs × (robots + page); see the lane doc |
| pilot wall time | ~5 min _(est.)_ | 100 × 27 s ÷ 20 |

## Phase 2: extraction (only for sites with a reviewed profile)

A careers URL alone does not extract anything. #991 extracts only from a **reviewed site profile**, and an unprofiled site stays `unsupported` (the harness `oak` fixture shows this).

The offline harness suggests where profiles are cheapest. On the synthetic corpus, JSON-LD pages extracted with a profile that declares no selectors.
- A minimal JSON-LD profile (origin, start URL, `strategies: ["jsonld"]`) is the first batch worth authoring.
- HTML and sitemap profiles need per-site selectors and review.

**Phase 2 throughput** is bounded by profile review, not by requests. #991's `SCALE.md` per-site figures apply: ~4 requests per site, 50 at most.

## What the owner runs or decides before any of this
- Enable `CUSTOM_CONNECTOR_ENABLED`, and set the user-agent contact URL.
- Approve the pilot and supply the sheet export.
- Decide the hit heuristic. "Reads as a careers page" needs a fixed rule list, because #991 forbids AI or LLM extraction; that rule list is not written yet.
- Pick one rule for hosts whose crawl-delay exceeds the spacing: #890 defers them, #991 lengthens the interval.
- Review the per-wave summary before the next wave starts.
