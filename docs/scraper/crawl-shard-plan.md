# Crawl shard plan (`crawl-shard-v1`, `crawl-ledger-v1`)

This is a DRAFT plan for the owner's discovery crawl over the 12,923 domains that `discovery.py` keeps from the custom_or_unknown export. **Nothing here runs a crawl or fetches a URL.** Every shard is `enabled: false`, and the run belongs to the owner.

The run rules themselves (politeness, retries, statuses, batches) are in `custom-connector-live-run-plan.md`. This doc covers only how the domains are split and how a run checkpoints and resumes.

| Fact | Value |
|---|---|
| Code | `scripts/scraper/custom_connector_scale/shards.py` |
| Files | `scripts/scraper/custom_connector_scale/crawl_shards/shards.jsonl` (one shard per line) and `shard_plan.json` |
| Input | the owner export, sha256 `6bcad63a…a332f615`, through `discovery.generate` |

## Sharding

| item | value |
|---|---|
| domains | **12,923**, each in exactly one shard |
| shard size | 50 (the #937 size the live-run plan already uses) |
| shard count | **259**: 258 of 50 and the last of 23 |
| ordering | domains sorted by `(sha256(domain), domain)` |
| assignment | shard `i` holds positions `50·i … 50·i+49` of that order |
| waves | pilot = shards 0–1 (100 domains); wave_1 = 2–21 (1,000); wave_2…wave_6 = 40 shards each (2,000); wave_7 = 222–258 (1,823) |
| `domains_digest` | `d1efdb8b789a7ed7dd5ae3462ae13fd2ee7f5751cea65d6f5d0d6d98f094512c` (sha256 of the shards' domain lists) |

**Why hash order:** the order depends only on the domain strings, not on export row order, so the same domains give the same shards on any machine. It also spreads the pilot across the whole list instead of the alphabetically first 100.

**Determinism proof:**
- Two `build` runs on the export produced byte-identical `shards.jsonl` (`cmp` equal; sha256 `28f895f1…e3a5c`).
- The tests rebuild from a shuffled input and get the same shards. `validate(committed, domains)` re-derives the assignment and compares.
- Each shard row carries the domain only. Rerun `discovery.py --sheet-csv` to get its candidate URLs, joining on `domain`, which is unique.

## Checkpoint and resume

1. The checkpoint is the ledger itself: one append-only `ledger.jsonl` per shard, written and flushed after each domain finishes.
2. **Resume:** `shards pending --shards shards.jsonl --shard N --ledger ledger.jsonl` lists the shard's domains that have no ledger record, in shard order. Every recorded domain is skipped, whether it passed or failed. A shard is done when that list is empty.
3. **Failure replay:** `… pending … --retry` lists only domains whose **latest** record is a retryable failure with `attempt < 3`. A later record for the same domain supersedes the earlier one, so a domain that recovered (for example `unreachable`, then `found`) is not replayed.
4. A ledger with an invalid record is refused, not repaired. Invalid means a wrong key set, a domain from another shard, an unknown outcome, `retryable` disagreeing with the outcome, or `attempt < 1`.

## Ledger record (`crawl-ledger-v1`)

Keys exactly, in this order:

| key | value |
|---|---|
| `ledger` | `"crawl-ledger-v1"` |
| `input_sha256` | the shard's `input_sha256` |
| `shard` | shard index |
| `domain` | the domain, which must be in that shard |
| `attempt` | 1, 2, 3… for this domain |
| `outcome` | `found`, `not_found` or `blocked_by_robots` (final); `deferred`, `unreachable` or `error` (failures) |
| `retryable` | `true` exactly for `deferred`, `unreachable` and `error` |
| `last_url` | the last candidate URL tried, or null |
| `http_status` | the last HTTP status, or null |
| `detail` | short text the crawler states (exception class, `Retry-After`), or null |
| `at` | UTC timestamp from the owner's run |

`blocked_by_robots` is final: a rerun does not retry a domain whose robots.txt refused it. The outcome names match the live-run plan's statuses.

## Throughput (all agent estimates, not measurements)

These reuse the live-run plan's assumptions: ~5 requests and ~27 s per domain, with 20 hosts in parallel.

| quantity | estimate |
|---|---|
| one shard (50 domains) | ~70 s _(agent estimate)_ |
| pilot (2 shards) | ~2–5 min _(agent estimate)_ |
| one 2,000-domain wave | ~45 min _(agent estimate)_ |
| all 259 shards | ~4.8 h _(agent estimate)_; ~14 h worst case _(agent estimate)_ |

The pilot's ledger replaces these numbers.

## Rebuild (offline)

```
python -m scripts.scraper.custom_connector_scale.shards build --sheet-csv <export> --out-dir scripts/scraper/custom_connector_scale/crawl_shards
```

The CLI refuses to write into `data/`, `scripts/config/` or `.github/`.
