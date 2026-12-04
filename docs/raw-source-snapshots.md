# Raw source snapshots (checklist row 25, first slice)

**Status: Partial. Offline first slice.** Migration `supabase/migrations/20261130a_raw_source_snapshots.sql` is
**NOT APPLIED**. Live database state is **unverified**. The feature flag is off by default. No production fetch,
database access or deploy was part of this slice. Row 25 stays Partial until the owner applies the migration
and a bounded live fixture proves writes and retention.

## Why a new table

The 10M schema (`20261116b`, also NOT APPLIED) has `internal_ingestion.job_source_records`. It is a mutable
staging record, not immutable history:

- `UNIQUE (source_id, external_job_id)` allows one row per job, so a changed payload cannot become a new version.
- `status`, `processed_at` and `error_message` are meant to change.
- `raw_payload` is `jsonb`. That re-orders keys, cannot hold HTML or XML, and is not byte-faithful.
- There is no hash, byte cap or retention.
- `source_id` is a uuid FK to a registry that is not live (the live key is text, e.g. `greenhouse:stripe`).
- `internal_ingestion` is hidden from PostgREST, but both ingestion writers use PostgREST with the service role.

`20261116b` is left untouched. The new table is `public.raw_source_snapshots`, service role only.

## What is stored

One row per distinct payload per `(source_key, external_job_id)`:
`id`, `source_key`, `external_job_id` (nullable), `ingestion_run_id` (nullable), `source_url` (sanitized),
`content_type`, `fetched_at`, `mapping_version`, `payload_sha256`, `payload_bytes`, `payload` (bytea, the exact
bytes), `retention_expires_at`, `created_at`.

## What is never stored

- **Request material:** request or response headers, cookies, auth tokens and API keys. There is no column for them.
- **Credentials in the URL:** userinfo, the fragment and any query parameter whose name looks like a credential
  (`key`, `token`, `secret`, `sig`, `auth`, `pass`, `session`, `cookie`, `credential`, `app_id`). Writers strip
  them, and a `CHECK` refuses them.
- **Truncated payloads:** see the byte cap below.

## Immutability and idempotency

- **Immutable:** a `BEFORE UPDATE` trigger refuses every `UPDATE`, even by the owner. No role has `UPDATE` or
  `DELETE`. The only delete path is the retention purge.
- **Idempotent:** the unique index is `(source_key, coalesce(external_job_id, ''), payload_sha256)`. Re-fetching
  identical bytes returns the existing `snapshot_id` with `created = false`.
- **Versioned:** different bytes get a new row, and the old row is never modified.
- **Integrity:** the database computes the hash and length from the bytes (`CHECK`s), never from the caller.

## Byte cap

- **Hard ceiling:** 1 MiB (1,048,576 bytes), enforced by a `CHECK` and inside `record_raw_source_snapshot`.
- **Writer cap:** writers can lower it with `RAW_SOURCE_SNAPSHOT_MAX_BYTES`, but never raise it.
- **Oversized payloads:** the writer returns `{status: "skipped", reason: "oversized", bytes, sha256}` and does
  not call the database. Nothing is truncated, because a partial payload is not evidence.

## mapping_version

`mapping_version` records which parser or mapping code read the payload, so a later change can be replayed and
compared. The default is `ts:<GITHUB_SHA[0:12]>` or `py:<GITHUB_SHA[0:12]>` (`ts:local` / `py:local` off CI).
`RAW_SOURCE_SNAPSHOT_MAPPING_VERSION` overrides it. Identical bytes keep the first row's `mapping_version`
(idempotent), so `mapping_version` tells you who first captured the payload, not every reader.

## Retention (PROPOSED default, not owner policy)

- **Default:** `retention_expires_at = fetched_at + 30 days`. Bounded to 1–180 days by a `CHECK`.
- **Configurable:** before applying, change the `p_retention_days DEFAULT 30` in the migration. Writers can also
  pass `RAW_SOURCE_SNAPSHOT_RETENTION_DAYS`.
- **Purge:** `purge_raw_source_snapshots(dry_run default true, batch_size default 1000, max 5000)` deletes only
  expired rows of this table. `NULL` is treated as a dry run.
- **Cron:** `scripts/retention-cron.ts` runs the purge only when `RAW_SOURCE_SNAPSHOTS_ENABLED=true`. It is
  fail-open when the migration is missing and logs to `cron_run_logs` as `raw_snapshot_purge`.

## Writers (flag off by default)

| Variable | Default | Effect |
| --- | --- | --- |
| `RAW_SOURCE_SNAPSHOTS_ENABLED` | unset (off) | `true` turns on capture/write and the retention purge step |
| `RAW_SOURCE_SNAPSHOT_MAX_BYTES` | 1048576 | Lower writer cap; cannot exceed the 1 MiB ceiling |
| `RAW_SOURCE_SNAPSHOT_RETENTION_DAYS` | unset (database default 30) | 1–180 |
| `RAW_SOURCE_SNAPSHOT_MAPPING_VERSION` | `ts:`/`py:` + short `GITHUB_SHA` | Override label |

**TypeScript (`scripts/ingest.ts`)**
- **Capture:** `politeFetchJson` and `politeFetchText` keep the response bytes only inside a per-source capture
  scope (`AsyncLocalStorage`, at most 25 bodies per source). With the flag off they take the original
  `res.json()` / `res.text()` path unchanged.
- **When it writes:** live runs only (not dry runs). Each body goes through `record_raw_source_snapshot`.
- **Results:** printed per source and in the run summary. They never change job writes, stats, `ingest_runs`
  or the exit code.
- **Missing migration:** a structured `table_missing` skip.
- **Write errors:** a structured `failed` result.

**Python (`scripts/scraper/raw_snapshots.py`)**
- Matching writer on the same RPC.
- **Wired** into `run_ingestion.py` (second slice, 4 Dec): `client_hooks()` returns `{}` unless the flag is on, the
  run writes (not `--dry-run`) and write credentials resolved, so with the flag off the HTTP client is built exactly
  as before. When on, an httpx response hook keeps final 2xx bodies only inside each source's `with_capture` scope
  (at most 25 per source, separate per concurrent source). Bodies are written after the scope closes (so the RPC
  response is never captured). Outcomes go to the run report as `raw_snapshots` counts; they never change the fetch
  result, job writes or the exit code. Tests: `scripts/scraper/test_raw_snapshot_capture.py`.
- Response bodies are stored byte-for-byte (by design: a redacted body is not evidence). Only the URL is redacted;
  request headers and cookies have no column. See owner question in `docs/verify/row25.md`.

## Owner application steps

1. Review the proposed 30-day retention default and the 1 MiB cap. Edit the migration before applying if needed.
2. Apply `20261130a_raw_source_snapshots.sql` in the Supabase SQL editor, then run
   `node scripts/record-migration.cjs 20261130a_raw_source_snapshots`.
3. Run a bounded live fixture: one source, `RAW_SOURCE_SNAPSHOTS_ENABLED=true`, and confirm `written` then
   `duplicate` on a re-run. Run `purge_raw_source_snapshots()` as a dry run. Unverified until done.
4. Only then set the flag in the ingestion and retention workflows.

## Rollback and rollback risk

The rollback is at the end of the migration: drop the two functions, the table (with its trigger and indexes),
and the trigger function. **It is irreversible: every stored snapshot is lost.** Turning the flag off is the
reversible way to stop writes.
