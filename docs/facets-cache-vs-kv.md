# Job-function facets: per-colo cache vs global KV

**Status**: OPEN DECISION, design input only. Nothing here is implemented. No writer exists.
**Scope**: `GET /api/jobs/job-functions` (`src/app/api/jobs/job-functions/route.ts`) and its sibling
`GET /api/jobs/categories` (`src/app/api/jobs/categories/route.ts`), which share the same cache shape.
**Not part of**: the cache-put fix (separate change, `cm-facets-cache-put-lands`). That fix makes the existing
per-colo cache land reliably. This document is about whether the per-colo cache is the right store at all, and it
is a separate decision with its own cost.

---

## 1. What the endpoint costs

The route answers from one Postgres RPC that counts the whole taxonomy. Measured on the preview build that carries
the cache and the 12s deadline (`cfa39a645`), a read that misses the cache takes **11.8-14.3s** from a real client
(SJC, curl, 7 calls). A read that hits takes **0.11s** in the same colo. Every number below comes from that build,
not from production: production (`f4da1f001` at the time of measurement) does not have the cache at all.

## 2. Measured, per colo

Cold = first request from that colo for that URL. Warm = a repeat of the same URL inside the 600s TTL.

| Colo            | Vantage          | Cold                | Warm   | Notes                                                      |
| --------------- | ---------------- | ------------------- | ------ | ---------------------------------------------------------- |
| SJC             | own egress, curl | 12.1s, 12.3s, 12.1s | 0.11s  | two calls between cold and warm still paid 11.4s and 12.9s |
| FRA (Nuremberg) | check-host `de1` | 12.05s              | 0.86s  |                                                            |
| India (Rajpura) | check-host `in2` | 12.32s              | 1.40s  |                                                            |
| Dallas          | check-host `us2` | 12.84s              | 11.23s | first call answered **503**; the failure populated nothing |
| Mumbai          | check-host `in1` | connect timeout     | -      | probe may be at fault; not counted as a finding            |

So a warm hit from a real client is **0.1-1.4s**, not the 4ms quoted earlier from a measurement taken close enough
to the edge to flatter it. Any status that quotes this cache quotes the 0.1-1.4s figure.

Population reliability, before the put fix: from one colo, three fresh-URL pairs, each pair the same URL twice -
13.4s -> 0.38s (populated), 14.3s -> 11.3s (**not** populated), 11.8s -> 0.12s (populated). **Two of three.** The
cause is documented by Cloudflare and matched the code: `cache.put()` "resolves to undefined regardless of whether
the cache successfully stored the response", and the route fired the write and handed it to `ctx.waitUntil` only
when a request context existed - which on Pages it often does not, so the write was cancelled when the response
ended. The put fix makes the response await the write in that case. Until it is deployed and re-measured, treat the
population rate as **2 of 3**.

### 2a. Correction: population is not the problem, and the first measurement was wrong

An earlier version of this document reported that one cold read in three never populated the cache, and a later
measurement put it at 4 of 11 pairs. **Both were artefacts of the measurement, not the cache.** The probes did not
record which colo answered, and this vantage is load-balanced across LAX, PDX, SEA and PHX, so a "pair" of calls
often went to two different colos - and a per-colo cache is supposed to miss there.

Measured with `cf-ray` recorded, on build `78030357a`:

| Pair | Colo cold -> warm | Cold   | Warm   | Result |
| ---- | ----------------- | ------ | ------ | ------ |
| n1   | PDX -> PDX        | 10.29s | 0.14s  | hit    |
| n3   | SEA -> SEA        | 10.17s | 0.14s  | hit    |
| n5   | PDX -> PDX        | 10.08s | 0.09s  | hit    |
| n6   | SEA -> SEA        | 9.96s  | 0.12s  | hit    |
| n2   | PDX -> SEA        | 9.54s  | 9.83s  | miss   |
| n4   | PDX -> PHX        | 9.66s  | 10.28s | miss   |
| n7   | SEA -> LAX        | 9.93s  | 10.55s | miss   |

**Four same-colo pairs, four hits. Three cross-colo pairs, three misses.** The cache stores and serves correctly inside
a colo.

Two consequences, both recorded rather than tidied away:

- The put fix (await the write, report its outcome) was built on the withdrawn premise. It is harmless, and the marks
  it added - `x-cm-cache-store: stored|hit|refused:<status>:<reason>` - are what made this correction possible at all:
  without them there was no way to tell a miss from a colo change.
- **Zero refusals** were seen across 24 calls on that build: the mark never read `refused:`. So the 413 /
  `stale-while-revalidate` theory is disproved, and nobody needs to re-test it. Storing under `public, max-age=600` is
  still the right header, but it was not the bug.

The cost that remains is the one this document is about: **each colo pays one full scan per URL per TTL**, and a reader
whose request lands in a colo that has not asked recently waits about 10 seconds. The number to measure is therefore
cold scans per day per colo, not a population rate.

## 3. The two stores, side by side

|                       | `caches.default` (current)                                                                                                                                                                    | Workers KV                                                                                                                                                                                            |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scope                 | **Per data centre.** "the contents of the cache do not replicate outside of the originating data center" ([Workers Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)) | Global; a write reaches central stores and each colo caches on first read ([How KV works](https://developers.cloudflare.com/kv/concepts/how-kv-works/))                                               |
| Warm latency          | measured 0.11-1.40s end to end from a client                                                                                                                                                  | not measured here; a hot KV read is served from the colo's own cache. Cold KV reads degrade through the regional tier to the central store                                                            |
| Cold cost to a reader | **one full 12s scan per colo per URL per TTL**                                                                                                                                                | one cold KV read (no Postgres scan) if a writer keeps the key fresh                                                                                                                                   |
| Staleness             | 600s TTL, per colo, and only if the write landed                                                                                                                                              | "up to 60 seconds or more" for a change made in another colo, or the `cacheTtl` set (default 60, minimum 30) ([Read key-value pairs](https://developers.cloudflare.com/kv/api/read-key-value-pairs/)) |
| Cost per read         | $0 (included in Workers)                                                                                                                                                                      | $0.0000005 (10M/month included, then $0.50 per million) ([KV pricing](https://developers.cloudflare.com/kv/platform/pricing/))                                                                        |
| Cost per write        | $0                                                                                                                                                                                            | 1M/month included, then $5.00 per million                                                                                                                                                             |
| Storage               | $0                                                                                                                                                                                            | 1 GB included, then $0.50/GB-month; the payload is 16.3 KB, so 1 GB holds about 65,000 copies                                                                                                         |
| Failure mode          | a put that silently does not land; a colo that never gets a hit                                                                                                                               | a write that has not propagated (bounded by `cacheTtl`); a writer that stops                                                                                                                          |

## 4. The arithmetic, so the decision has numbers

**Reader-seconds spent on cold scans.** One full scan is about 12s. The number of scans paid per day is bounded by
distinct (colo, URL, TTL window) triples that receive traffic:

```
scans/day  <=  colos with traffic  x  windows per day (86,400 / 600 = 144)  x  distinct URLs
```

The bound is only reached if every colo is asked for every URL in every window. With ~300 colos that ceiling is
43,200 scans/day, which is the worst case, not a forecast. At current traffic the real number is whatever the
request logs say per colo; **that is the measurement this decision is waiting on**, and it is not in this document.

**Why the input is missing.** Per-colo request counts for this endpoint live in Cloudflare's per-colo analytics,
which sit behind the company Cloudflare account. That account signs in with Google SSO and no credential for it is
available to this run, so the number cannot be pulled by us. The decision therefore waits on the owner opening that
page, or on traffic becoming measurable some other way. No estimate is offered in its place: an estimated request
count is exactly the kind of number that turns into a decision nobody checked.

**KV bill at any plausible traffic.** Reads are $0.50 per million after the first 10M. A month of 10M reads costs
$0.00; 100M reads costs $45.00. Writes: a key refreshed every 10 minutes is 4,320 writes a month, inside the 1M
included. Storage is one 16.3 KB value. **The KV bill rounds to zero at this endpoint's scale.**

**What actually costs.** A writer: either a Worker with a cron trigger (new deployable, Workers Paid plan for cron
triggers, $5/month) or a scheduled GitHub Action calling the KV REST API with a scoped token (no new deployable, but
a new secret and a job that can fail silently). Plus the change to the route to read KV first and fall back to the
RPC, plus a cell proving the fallback writes back. That is the real price, and it is engineering time and a new
moving part, not money.

## 5. Decision criteria (no recommendation yet)

- The cache populates correctly per colo (section 2a), so the reader's worst case is **one cold ~10s read per colo per
  URL per TTL**. Whether that is acceptable is a traffic question, and it needs cold scans per day per colo to answer.
- KV becomes worth its writer when the measured cold-scan count per day is high enough that the reader-seconds lost
  to cold scans are a real cost. The comparison is `scans/day x 12s` of reader time against one scheduled writer and
  its failure modes.
- The decision does not change the put fix, and the put fix does not depend on it: with KV in place a reliable
  per-colo cache is still the cheapest first tier.

## 6. Follow-ups

1. Re-measure the population rate per colo after the put fix is deployed (three same-URL pairs from SJC, FRA and
   India; method recorded in the working notes).
2. Get per-colo request counts for this endpoint from the logs. Without them, section 5 has no input.
3. Decide KV on that evidence. No writer is to be built before that decision.
