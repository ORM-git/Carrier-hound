# Raw snapshot store, offline companion to #910 (`raw-snapshot-store-offline-v1`)

**Row 25 status: Partial, unchanged.** The row 25 store already exists on main. #910 merged
`public.raw_source_snapshots` (migration `20261130a`, **NOT APPLIED**, flag `RAW_SOURCE_SNAPSHOTS_ENABLED` off) plus
the `raw_snapshots.py` and `rawSourceSnapshot.ts` writers. See `docs/raw-source-snapshots.md`.

#910 already provides:
- exact bytes, with sha256 and length `CHECK`s computed from the bytes;
- idempotency on `(source_key, coalesce(external_job_id,''), payload_sha256)`;
- a trigger that refuses every `UPDATE`;
- a 1 MiB cap and `mapping_version`;
- a dry-run-default TTL purge.

This module adds no second store and no second write path. It is the offline layer #910 lacks, run over an
**export in #910's exact row shape**:

| Concern | #910 | This module |
|---|---|---|
| Storage, write, dedupe, immutability | the table, RPC, unique index and trigger | re-checks the same invariants on an export. The catalog is append-only (`Catalog.add` is the only mutator) and has no update, overwrite, delete or evict function. |
| Replay after a mapping change | "service role reads for replay", with no replay code | `replay()` runs the **real** `fetchers.fetch_greenhouse` / `fetch_lever` / `fetch_ashby` on the stored bytes |
| Tamper evidence after write | `CHECK`s at insert only | `verify()` re-hashes every stored payload |
| Bounds | 1 MiB per payload | per-source `max_snapshots_per_source` and `max_bytes_per_source`. Overflow is `OVER_LIMIT` and is never evicted. |
| Retention | one TTL (30 days proposed) and a purge | retention classes (`evidence_keep`, `rolling_n`) as a `DRY_RUN_ONLY` plan. The plan flags where #910's TTL would purge evidence. |
| Join to the scraper stack | `source_key` text only | provider, token, board URL, source row and evidence hash from #945 (which carries #933's), plus provenance ids for #944 and #945 |

Everything is offline and unwired: no database, fetch, deletion or ingestion wiring. `OFFLINE_ONLY` is not live
storage, ingestion or approval evidence.

```
python -m scripts.scraper.raw_snapshot_store build --export export.json --config config.json --clock 2026-12-03T00:00:00Z \
    [--registry-plan DRY_RUN_ONLY.plan.json] [--discovery discovery_report.json] \
    [--replay <sha256>[@<source_key>]=<mapping_version> ...] --out-dir out/
python -m scripts.scraper.raw_snapshot_store verify --export export.json      # exit 1 on any changed byte
```

## Inputs

**Export (`raw-source-snapshot-export-v1`).** `rows[]` have exactly #910's columns, with the `bytea` payload as
base64:
`id, source_key, external_job_id, ingestion_run_id, source_url, content_type, fetched_at, mapping_version,
payload_sha256, payload_bytes, payload_b64, retention_expires_at, created_at`.

A row is `invalid` (listed in `rejected`) unless all of these hold, matching #910's `CHECK`s:
- `payload_b64` decodes, and its sha256 and length match `payload_sha256` and `payload_bytes`;
- the size is between 1 and 1 MiB;
- `source_url` is already in `raw_snapshots.sanitize_source_url` form;
- `retention_expires_at` falls within `(fetched_at, fetched_at + 180 days]`;
- `mapping_version` is between 1 and 64 characters.

**Config (`raw-snapshot-store-config-v1`).** Caller-supplied; nothing is defaulted.

```json
{"limits": {"max_snapshots_per_source": 10, "max_bytes_per_source": 5000000},
 "retention_classes": {"evidence_keep": {"kind": "evidence_keep"}, "rolling_1": {"kind": "rolling_n", "n": 1}},
 "assign": [{"when": "registry_action_in", "values": ["add", "update", "conflict"], "class": "evidence_keep"},
            {"when": "default", "class": "rolling_1"}]}
```

`when` is one of `registry_action_in`, `source_key_prefix` or `default`, and the list must end with `default`.

**Joins (optional).**
- **#945** `registry-dry-run-v1` plan: matched on `candidate.key == source_key`. It gives `board_url`, `source_row`,
  `evidence_hash` and `registry_action`.
- **#944** `career-page-discovery-v1` report: matched on `ats_candidates[].destination == source_key`.
- Neither artifact has record ids, so this module defines them:
  - `registry-dry-run-v1:<plan_fingerprint>:<key>`;
  - `career-page-discovery-v1:<source_version>:<source_row>`.

## Write semantics (offline catalog)

- **`written`:** a new #910 identity, `(source_key, external_job_id or '', payload_sha256)`.
- **`duplicate`:** the byte-identical row again. Counted in `dedupe_hits`.
- **`conflict`:** the same identity with any differing field. Both rows are named, with `differs`, and the first row is
  kept. A real #910 export can never hold two rows with one identity, so this means two exports disagree.
- **`invalid`:** fails the checks above.
- **`OVER_LIMIT`:** the per-source cap would be exceeded. The row is not accepted, nothing is evicted, and the
  report gives `{status, source_key, limit, cap, value, rejected_row_id}`.
- The same bytes under different sources are separate rows sharing one content key (`content_dedupe_hits`).
- Stored rows are read-only views (`MappingProxyType`).

## Replay

`replay(key, mapping_version, clock[, source_key])`:
- patches `fetchers.request_with_backoff` to serve the stored bytes, and `fetchers._iso_now` to return the caller's
  clock;
- drives the coroutine without an event loop, so any real I/O is refused.

It records:
- `requested_mapping_version` and `captured_mapping_version` (the row's), and `remapped`;
- `parser` (the exact function) and `parser_code_sha256` (sha256 of `fetchers.py`, the code actually run);
- `requests_served_from_snapshot`, `jobs`, `output_sha256` and `output`.

Replay is deterministic for the same key, parser code and clock. An ambiguous key (the same bytes under several
sources) needs `@source_key`. Only single-request parsers (greenhouse, lever, ashby) replay; others are
`unsupported_parser`.

`mapping_version` is a label. The parser that really ran is identified by `parser_code_sha256`, because an
offline replay can only run the checked-out code.

## Outputs (`--out-dir`; refused under `data/`, `.github/` or `supabase/`)

**`OFFLINE_ONLY.snapshot_manifest.json`** has `status: OFFLINE_ONLY`, `contract_version`, `store`,
`export_contract`, `clock`, `records[]`, `writes[]`, `conflicts[]`, `rejected[]`, `over_limit[]`, and
`claims: {live_storage: false, ingestion: false, approval: false, deletes_performed: 0}`. A record:

```json
{"key": "6d759c4e…", "id": "00000000-0000-4000-8000-000000000001",
 "identity_910": ["greenhouse:acmerobotics", "", "6d759c4e…"],
 "source_identity": {"provider": "greenhouse", "token": "acmerobotics", "board_url": "https://boards.greenhouse.io/acmerobotics",
   "source_url": "https://boards-api.greenhouse.io/v1/boards/acmerobotics/jobs?content=true&pay_transparency=true",
   "source_row": 2, "evidence_hash": "9add7820…"},
 "registry_action": "add",
 "provenance": {"registry_dry_run_record_id": "registry-dry-run-v1:fe092957…:greenhouse:acmerobotics",
                "discovery_record_ids": ["career-page-discovery-v1:export-2026-11-30:2"]},
 "join_note": null, "fetched_at": "2026-11-28T10:00:00Z", "content_type": "application/json", "byte_size": 1042,
 "mapping_version_at_write": "py:a1b2c3d4e5f6", "retention_expires_at": "2026-12-28T10:00:00Z",
 "external_job_id": null, "ingestion_run_id": "python-ingest-run-1", "retention_class": "evidence_keep"}
```

**`OFFLINE_ONLY.store_stats.json`**:

```json
{"status": "OFFLINE_ONLY", "rows_accepted": 6,
 "per_source": {"ashby:societedemo": {"snapshots": 1, "bytes": 1448, "status": "ok"},
                "greenhouse:acmerobotics": {"snapshots": 2, "bytes": 1705, "status": "ok"}, …},
 "dedupe_hits": 1, "content_dedupe_hits": 1, "distinct_payloads": 5, "bytes_total": 6399,
 "conflicts": 1, "rejected": 0, "over_limit": 0, "replay_runs": 2, "replays_ok": 2}
```

**`DRY_RUN_ONLY.retention_plan.json`** has `{status: DRY_RUN_ONLY, clock, deletes_performed: 0, counts, entries[]}`.
Each entry is `{id, source_key, external_job_id, payload_sha256, retention_class, action, reason,
retention_expires_at}`, where `action` is one of:
- `keep`;
- `would_purge` (beyond `rolling_n`, or #910's TTL has passed);
- `keep_but_ttl_conflict` (an `evidence_keep` row whose #910 TTL has already passed, so #910's purge would delete
  it; the owner must extend retention before any purge).

**`OFFLINE_ONLY.replay_runs.json`** has `{status, runs[]}`, with each run as described above:

```json
{"snapshot_key": "6d759c4e…", "source_key": "greenhouse:acmerobotics", "requested_mapping_version": "py:remap-2026-12",
 "captured_mapping_version": "py:a1b2c3d4e5f6", "remapped": true, "status": "replayed",
 "parser": "scripts.scraper.fetchers.fetch_greenhouse", "parser_code_sha256": "5cf800e1…",
 "requests_served_from_snapshot": ["GET https://boards-api.greenhouse.io/v1/boards/acmerobotics/jobs?content=true&pay_transparency=true"],
 "jobs": 2, "output_sha256": "98e67abe…", "clock": "2026-12-03T00:00:00Z"}
```

**`OFFLINE_ONLY.summary.md`** is a human summary, with every conflict and `OVER_LIMIT` named.

## Sample (`scripts/fixtures/raw_snapshot_store`, synthetic)

**Payloads** are the repo's `scripts/fixtures/{greenhouse,ashby,lever}-response.json`.

**Join inputs:**
- `registry_dry_run.plan.json` is merged #945's CLI output for #933's fixture wave.
- `career_discovery.json` is #944's CLI output for its fixture.

Both are read only.

**The 8 export rows:**
1. greenhouse:acmerobotics, current.
2. greenhouse:acmerobotics, an older version whose #910 TTL has passed.
3. ashby:societedemo.
4. lever:boltlabs, current.
5. lever:boltlabs, older.
6. lever:boltlabsmirror, the same bytes as row 4.
7. A byte-identical copy of row 1.
8. Row 3's identity with a different `id` and `mapping_version`.

**Result at clock `2026-12-03`:**
- Writes: `written`×6, then `duplicate` and `conflict` (rows 3 and 8 differ in `id` and `mapping_version`).
- Content dedupe: 1.
- Retention: keep 4. Row 5 is `would_purge` (rolling_1). Row 2 is `keep_but_ttl_conflict`, because it is evidence
  (#945 `add`) and #910's 30-day TTL expired on 2026-11-19.
- Replay of row 1 gives 2 jobs, with the same `output_sha256` under its captured label and under the remap label
  (same code). The remap is recorded.

## Not done here

Applying migration `20261130a`, enabling the flag, wiring the Python writer into `run_ingestion.py`, any database read
or write, real retention or deletion, and any fetch. Row 25 stays Partial until the owner applies #910's migration
and a bounded live fixture proves writes, as `docs/raw-source-snapshots.md` says.
