# Database Statement Timeout Discipline & Invocation Architecture

## 1. Context & Problem Statement

In the CareerMonke database architecture, PostgreSQL function execution previously relied on default connection settings:
- Direct connections and background worker pools in Supabase have an unbounded default (`statement_timeout = 0`) unless explicitly configured.
- Several critical database functions execute with `SECURITY DEFINER` privileges, operating with full owner authority.

### The Connection Pool Exhaustion Risk
When a heavy `SECURITY DEFINER` function encounters unexpected sequential scans, lock contention, autovacuum lock queues, or bloated indices, it holds an open transaction and an exclusive connection slot in the database pool (`pgbouncer` transaction pooler). Runaway queries holding connections for several minutes saturate the pool, leading to connection queueing and cascading `504 Gateway Timeout` errors across the platform.

Bounding statement timeouts provides a hard ceiling: if a query stalls, PostgreSQL terminates execution with error `57014 (query_canceled)` and immediately releases table locks and connection pool slots.

---

### What a 15-second ceiling means for anything new

Every RPC on the REST route has 15 seconds, not 120, and that is invisible from the SQL: a query that reads comfortably inside `statement_timeout = 120s` when run in the SQL editor will be cancelled at 15 through `supabase.rpc`. Anything that scans `jobs` or `job_descriptions` through PostgREST therefore has a hard ceiling the SQL does not show. Two consequences worth knowing before designing against the database's own number:

- A read that plans to spend 30 seconds on the server must not be an RPC, whatever its own catalog timeout says.
- The measured plans in this repo that already take 12-14 seconds on `jobs` (the enrichment candidate read, for one) sit inside that ceiling by three seconds. They are not slow; they are close to the edge, and the edge is 15.

## 2. Invocation Route Classification & Mechanics

To apply timeouts correctly, execution must be distinguished by how callers connect to PostgreSQL:

### Route 1: Supabase REST API (`supabase.rpc`)
- **Callers**: `scripts/retention-cron.ts`, `scripts/ingest.ts`, Next.js API routes (`src/lib/...`).
- **Protocol**: HTTP POST to `/rest/v1/rpc/<func>`.
- **Mechanics**: PostgREST executes a single standalone `SELECT public.<func>(...)` command.
- **Function Timeout Support**: **Function-level `ALTER FUNCTION ... SET statement_timeout` IS fully supported and effective for REST RPC calls** per [Supabase documentation](https://supabase.com/docs/guides/database/postgres/timeouts). When PostgREST calls the function, PostgreSQL applies the function-level configuration parameter (`pg_proc.proconfig`) for that execution.
- **The real ceiling is a role setting, not a gateway**: measured 22 Dec 2026, a 70-second `pg_sleep` called through `POST /rest/v1/rpc/...` with the service-role key returned `57014 canceling statement due to statement timeout` after **15.8 seconds**. A probe function returning `current_setting('statement_timeout')` as `service_role` answered `15s`. PostgREST connects as `authenticator`, which carries `statement_timeout=15s`, and that setting follows the session into `SET ROLE service_role`; the database-level 120s in `postgresql.conf` never comes into play on this route. There is no 60-second gateway to design against: the budget is 15s, and anything that needs longer has to leave the RPC route.
- **Client-Side Abort Caveat**: An `AbortController` or `AbortSignal` on the JavaScript client only terminates the client-side HTTP waiting state. **Client abort does NOT cancel ongoing PostgreSQL backend execution or release database locks.** Real backend cancellation and lock release occur only when PostgreSQL's `statement_timeout` triggers on the server.

### Route 2: Direct PostgreSQL Connection (Session / Transaction Pooler)
- **Callers**: Direct database CLI scripts, DBA tooling, migration runners connecting via port 5432 (direct) or port 6543 (pgbouncer).
- **Mechanics**: When running multi-statement transactions (`BEGIN; ... COMMIT;`), function-level settings apply during the function's execution, but callers should explicitly arm transaction-level protection:
  ```sql
  BEGIN;
  SET LOCAL statement_timeout = '30s';
  SELECT public.purge_operational_logs(false);
  COMMIT;
  ```

### Route 3: `pg_cron` Scheduled Background Worker
- **Callers**: Background tasks scheduled inside the PostgreSQL engine.
- **Mechanics**: Runs directly in the engine as the postgres/cron superuser. Jobs should be wrapped in transaction commands with explicit local timeouts:
  ```sql
  SELECT cron.schedule(
    'hourly-worldwide-refresh',
    '0 * * * *',
    $$BEGIN; SET LOCAL statement_timeout = '30s'; SELECT public.refresh_worldwide_company_counts(); COMMIT;$$
  );
  ```

---

## 3. Role-Level Timeout Rationale

- **`authenticator` Role**: PostgREST connection pooler role. Already configured with `statement_timeout = '15s'`, `lock_timeout = '5s'`, and `idle_in_transaction_session_timeout = '60s'` in migration `20261105c_database_safety.sql`. It does not need re-assertion.
- **`service_role` Role**: **Omitted from a role-level timeout of its own, but it does not escape one.** `pg_db_role_setting` has no entry for `service_role`, and that was read as "no ceiling". It is not: PostgREST authenticates as `authenticator`, whose `statement_timeout=15s` is applied to the session before the role switch, so every service-role RPC runs under 15 seconds. Measured 22 Dec 2026 with a probe that returns `current_setting('statement_timeout')` as `service_role`: `15s`. Anything that genuinely needs longer must not go through `supabase.rpc`.

---

## 4. Heavy RPC Catalog & Proposed Budgets

> **Note on Budgets vs Measurements**: The values below represent **proposed operational safety budgets and bounding ceilings**, not measured production latency metrics. (Unverified "p99" figures have been removed per review discipline).

| Function Name & Argument Signature | Defining Migration | Workload Domain | Read / Maintenance | Proposed Timeout Budget | Rationale & Route Constraints |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `refresh_worldwide_company_counts()` | `20261101_lock_scraper_metadata.sql`, `20261106d_matview_refresh_log.sql` | Aggregate Snapshot | Read / Refresh Matview | **30s** | Refreshes materialized view across active listings. 30s bounds lock retention during peak load. |
| `db_health_snapshot()` | `20261108b_db_health_snapshot.sql` | Observability | Read-Only Snapshot | **5s** | Queries system statistics. Pre-existing 5s setting preserved from `20261108b`. |
| `analyze_after_ingest()` | `20261106q_analyze_after_ingest.sql` | Maintenance / Stats | Read / Stats Sampling | **15s** | Samples statistics on `jobs`, `job_descriptions`, and `companies`. Invoked by `scripts/ingest.ts` over REST. |
| `dedupe_jobs_by_role(boolean)` | `20261107a_jobs_role_dedupe.sql` | Feed / Deduplication | Read Scan / Partition Ranking | **30s** | Scans and partitions active listings by role key. 30s bounds full scans. |
| `archive_expired_jobs(boolean, interval)` | `20261106l_job_archival.sql` | Retention & Archival | Read / Prune | **30s** | Moves inactive expired jobs past retention threshold. Invoked by `scripts/retention-cron.ts` over REST. |
| `reindex_bloated_indexes(integer, boolean)` | `20261106m_reindex_maintenance.sql` | Maintenance / Indexing | Reindex Loop | **none of its own (15s from the role)** | `pg_proc.proconfig` is `search_path=public` only, so the catalog row above claiming 60s describes a setting that was never applied. The effective ceiling is the 15s role setting. See the section below: this function must not be given a longer leash. |
| `purge_operational_logs(boolean)` | `20261106a_data_retention.sql`, `20261106f_funnel_events_retention.sql` | Retention & Pruning | Read / Prune | **30s** | Scans 8 operational tables past retention windows. Invoked by `scripts/retention-cron.ts` over REST. |
| `purge_row_change_history(boolean)` | `20261106c_change_history_triggers.sql` | Retention & Pruning | Read / Prune | **30s** | Prunes historical row mutation audit records. |
| `purge_soft_deleted_account_data(interval)` | `20261106h_soft_delete_tombstones.sql` | Retention & Pruning | Read / Prune | **30s** | Prunes tombstoned user data past grace period. |
| `cleanup_expired_rate_limits()` | `20261020_rate_limits.sql` | Rate Limiting | Read / Prune | **10s** | Deletes expired rate-limit windows. |
| `check_rate_limit(text, integer, integer)` | `20261020_rate_limits.sql` | Rate Limiting | Hot OLTP Path | **2s** | Atomic rate limit check on request ingress. Must fail fast within 2s to protect API SLAs. |
| `outbox_claim_batch(text, integer, integer, text)` | `20261107c_outbox_queue.sql`, `20261107e_outbox_fencing.sql` | Digest & Queue | Read (Skip Locked) | **5s** | Background workers claim queued outbox batches using `FOR UPDATE SKIP LOCKED`. |
| `claim_search_alert_window(uuid, integer)` | `20261107f_search_alert_send_windows.sql` | Alert Dispatch | Read & Lock | **5s** | Atomic window reservation for search alert notifications. |
| `release_search_alert_window(uuid, timestamptz)` | `20261107f_search_alert_send_windows.sql` | Alert Dispatch | Read & Release | **5s** | Release reservation after alert delivery. |

---

## 5. Maintenance Loop Behavior: `reindex_bloated_indexes`

### Loop & Transaction Abort Mechanics
`public.reindex_bloated_indexes(min_size_mb, dry_run)` iterates sequentially over all indexes exceeding `min_size_mb`:
1. **Cumulative Timeout Boundary**: The statement timeout applies to the **entire function execution**, not to each individual index rebuild.
2. **Transaction Abort on Error 57014**: If `statement_timeout` triggers during rebuild, PostgreSQL raises error code `57014 (query_canceled)`. The entire transaction rolls back, meaning cron observers detect a complete failure rather than partial completion.
3. **REST Invocation Ceiling**: When called via `supabase.rpc` in `scripts/retention-cron.ts`, the Supabase REST gateway hard-caps requests at 60 seconds. Therefore, catalog timeout is set to `60s` to fit the REST bound.
4. **Direct Connection for Unconstrained Reindex**: For heavy maintenance passes where total index rebuild time exceeds 60s, reindex maintenance must be executed via **direct connection** (session pooler) with a transaction-local timeout (`SET LOCAL statement_timeout = '300s'`) or batched using a higher `min_size_mb` threshold.

---

## 6. Migration Application & Verification Runbook

The migration is defined in:
`supabase/migrations/20261112b_statement_timeouts.sql`

### Pre-Apply Capture Step (Run Before Applying)
Before applying the migration, query and record existing `proconfig` values in your maintenance deployment log:
```sql
SELECT
  p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS arguments,
  p.proconfig AS current_configuration
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'refresh_worldwide_company_counts', 'db_health_snapshot', 'analyze_after_ingest',
    'dedupe_jobs_by_role', 'archive_expired_jobs', 'reindex_bloated_indexes',
    'purge_operational_logs', 'purge_row_change_history', 'purge_soft_deleted_account_data',
    'outbox_claim_batch', 'cleanup_expired_rate_limits', 'check_rate_limit',
    'claim_search_alert_window', 'release_search_alert_window'
  )
ORDER BY p.proname;
```
*Repository baseline expectation*: `db_health_snapshot()` has `statement_timeout = '5s'`; all other 13 functions have `proconfig IS NULL`.

### Manual Execution Flow (Owner)
1. Open the Supabase Dashboard SQL Editor.
2. Execute `supabase/migrations/20261112b_statement_timeouts.sql`.
3. Record the migration in `schema_migrations`:
   ```bash
   node scripts/record-migration.cjs 20261112b_statement_timeouts
   ```

### Post-Apply Verification Query
```sql
SELECT
  p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS arguments,
  p.proconfig AS configuration
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proconfig::text LIKE '%statement_timeout%'
ORDER BY p.proname;
```

### Operational Note: PostgREST Config Reload
Per official [Supabase documentation](https://supabase.com/docs/guides/database/postgres/timeouts), whenever role-level settings or schema parameters affecting the API are updated, PostgREST must be notified to reload its configuration:
```sql
NOTIFY pgrst, 'reload config';
```
*(This command is for the deployment runbook; it is not included in the migration script).*

---

## 7. Exact Rollback Strategy

> **Important**: In PostgreSQL, `ALTER FUNCTION ... RESET statement_timeout` removes the function-level configuration from `pg_proc.proconfig`, causing the function to revert to inheriting the caller role or database configuration. It does **not** guarantee an unbounded baseline if the role or database has a default.

### Exact Restoration Commands:
```sql
-- Restore function configurations to repository pre-migration baselines:
ALTER FUNCTION public.refresh_worldwide_company_counts() RESET statement_timeout;

-- PRESERVE existing 5s setting from 20261108b (DO NOT RESET BLINDLY):
ALTER FUNCTION public.db_health_snapshot() SET statement_timeout = '5s';

ALTER FUNCTION public.analyze_after_ingest() RESET statement_timeout;
ALTER FUNCTION public.dedupe_jobs_by_role(boolean) RESET statement_timeout;
ALTER FUNCTION public.archive_expired_jobs(boolean, interval) RESET statement_timeout;
ALTER FUNCTION public.reindex_bloated_indexes(integer, boolean) RESET statement_timeout;
ALTER FUNCTION public.purge_operational_logs(boolean) RESET statement_timeout;
ALTER FUNCTION public.purge_row_change_history(boolean) RESET statement_timeout;
ALTER FUNCTION public.purge_soft_deleted_account_data(interval) RESET statement_timeout;
ALTER FUNCTION public.outbox_claim_batch(text, integer, integer, text) RESET statement_timeout;
ALTER FUNCTION public.cleanup_expired_rate_limits() RESET statement_timeout;
ALTER FUNCTION public.check_rate_limit(text, integer, integer) RESET statement_timeout;
ALTER FUNCTION public.claim_search_alert_window(uuid, integer) RESET statement_timeout;
ALTER FUNCTION public.release_search_alert_window(uuid, timestamptz) RESET statement_timeout;
```
If your pre-apply capture identified custom proconfig settings in your environment, restore those specific captured values.

## Why `reindex_bloated_indexes` must never get a longer timeout

Measured 22 Dec 2026, on the live database:

- The function loops over every public-schema index of 50MB or more and runs a **plain `REINDEX INDEX`** on each, inside a single statement. At the default threshold that is **24 indexes, 2.37GB, 23 of them on `jobs`** (825,000 live rows), the largest being `jobs_feed_covering_idx` at 281MB.
- Plain `REINDEX INDEX` takes an **ACCESS EXCLUSIVE lock on the table**, for the whole rebuild. It is not "a short write lock on one index at a time", which is what `20261106m_reindex_maintenance.sql` says and what the design rests on. With this loop, `jobs` is locked against reads as well as writes for the sum of 23 rebuilds.
- The 15-second cancel is therefore the only thing standing between this function and the feed going down for minutes. The weekly failure since 14 Dec is the timeout doing its job, not a fault in it.

Raising `statement_timeout` for this function converts a harmless weekly failure into a guaranteed outage window. The repair is the other direction:

- `REINDEX INDEX CONCURRENTLY` does not block reads or writes. It cannot run inside a transaction block, which is why it cannot live inside this function, and why the loop has to leave the database rather than be given more time.
- The shape: a read-only function answers which indexes qualify (by measured bloat, not by size); the caller then issues one `REINDEX INDEX CONCURRENTLY <index>` per statement over a direct connection, with its own per-statement timeout, one or two per run, never two on the same table at once.
- That shape now exists (28 Dec 2026): `scripts/reindex-concurrently.ts` asks this function for candidates with `dry_run = true`, reads `public.index_maintenance_log` for when each index was last rebuilt, plans one index, and issues one `REINDEX INDEX CONCURRENTLY` through `psql` on its own connection with `statement_timeout = 300s` set for that statement only. The retention cron no longer calls this function to rebuild anything, and the workflow runs the rebuild as its own step so a failed rebuild fails the run instead of being swallowed.
- The plan is least-recently-rebuilt first, never-rebuilt ahead of everything, larger index breaking a tie, and never two indexes on the same table in one run (`src/lib/maintenance/reindexPlan.ts`). It has to be: the function orders by size descending, so a plan that just took the first row would rebuild `jobs_feed_covering_idx` every week and never touch the other twenty-two.
- The threshold stays a threshold, not a bloat measure. The function still selects by `pg_relation_size`, which is why `docs/db-health-probe.md` leaves physical bloat unmeasured; one index a week makes that tolerable rather than correct, and a bloat measure is a separate change.
