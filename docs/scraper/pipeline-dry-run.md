# careers_page pipeline dry run (`custom-pipeline-dryrun-v1`)

**What it is:** an offline, end-to-end assembly of the careers_page lane over **SYNTHETIC** fixtures. It proves the stages fit together before the owner's live run. Nothing here fetches a URL, and nothing writes to the registry, scheduled or seed files. Every manifest row is `enabled: false`.

| Fact | Value |
|---|---|
| Code | `scripts/scraper/custom_connector_scale/pipeline.py` |
| Artifact | `scripts/scraper/custom_connector_scale/pipeline_dryrun.json` |
| Tests | `scripts/scraper/custom_connector_scale/test_pipeline.py` |
| Fixtures | #999's `corpus.SITES` (15 sites, 5 families) plus one synthetic unreachable host (`pipeline.EXTRA_SITES`, `pine`) |

## Stages

| # | stage | uses (unchanged) | output |
|---|---|---|---|
| 1 | discovery | `discovery.generate` over each site's stated URL | ranked candidates per domain |
| 2 | fetch | the fixture's pages; `fetch_error` stands for the owner's fetcher failing | pages, or a ledger record `unreachable` |
| 3 | extract | `harness.run_site` → #991 `connector.extract_site` | normalized rows, or `unsupported` with the connector's reason |
| 4 | honesty | rows must equal the hand-derived `expect` fields, with keys inside `ROW_KEYS` | a pass, or a ledger record `error` |
| 5 | emit | | DRAFT manifest rows (`draft_unverified`, `enabled:false`); every failure becomes a `crawl-ledger-v1` record |

A site whose corpus entry names a `knownLimit` (`maple`, unclosed `<li>`/`<a>`) is **held back** to the ledger even though it matches its expectation. Malformed markup never reaches the manifest.

## Per-stage counts (counted from the run)

| count | value |
|---|---|
| sites in | 16 |
| discovery: domains with candidates / candidates / stated URL among candidates | 16 / 194 / 15 (`oak.example/` is not careers-shaped) |
| fetched / unreachable | 15 / 1 |
| extracted / unsupported | 9 / 6 |
| rows extracted / honest / held back (known limit) / failed honesty | 13 / 12 / 1 site / 0 |
| **manifest rows** | **12** |
| **ledger records** | **8**: not_found 5, blocked_by_robots 1, error 1, unreachable 1 |

**Ledger sample** (`at` is null because a dry run has no clock; `input_sha256` is `"synthetic"`):

```json
{"ledger": "crawl-ledger-v1", "input_sha256": "synthetic", "shard": 0, "domain": "pine.example", "attempt": 1,
 "outcome": "unreachable", "retryable": true, "last_url": "https://pine.example/careers", "http_status": null,
 "detail": "connect: synthetic DNS failure", "at": null}
```

| failure shape | fixture | ledger outcome |
|---|---|---|
| unreachable host | pine | `unreachable` (retryable) |
| robots unreachable (503 → disallow all) | nettle | `blocked_by_robots` |
| no jobs found: selector mismatch, empty page, client-side widget, iframe | cedar, larch, grove, iris | `not_found` |
| no reviewed profile | oak | `not_found` (the connector's reason is kept in `detail`) |
| malformed markup | maple | `error`, held back |

## Determinism

- Two runs render byte-identical JSON. The tests assert it, and `--check` compares the committed artifact against a fresh run.
- The artifact's sha256 is `8034d2c6f60591bcd2a8499fb96ab73943b1baa6579ef6992f1da57d001c1494`.
- Rebuild or check it with:
  ```
  python -m scripts.scraper.custom_connector_scale.pipeline [--check]
  ```

## Limits

- **The fixtures are synthetic.** Their family mix is an agent guess, not the population's, so these counts prove the wiring, not coverage.
- **Discovery is checked for shape only.** This dry run does not pick which candidate gets fetched. The fixture's stated URL is the page "fetched".
