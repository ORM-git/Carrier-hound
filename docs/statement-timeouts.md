# Database Statement Timeout Discipline & Invocation Architecture

## 1. Context & Problem Statement

In the CareerMonke database architecture, PostgreSQL function execution previously relied on default connection settings:
- Direct connections and background worker pools in Supabase have an unbounded default (`statement_timeout = 0`) unless explicitly configured.
- Several critical database functions execute with `SECURITY DEFINER` privileges, operating with full owner authority.

### The Connection Pool Exhaustion Risk
When a heavy `SECURITY DEFINER` function encounters unexpected sequential scans, lock contention, autovacuum lock queues, or bloated indices, it holds an open transaction and an exclusive connection slot in the database pool (`pgbouncer` transaction pooler). Runaway queries holding connections for several minutes saturate the pool, leading to connection queueing and cascading `504 Gateway Timeout` errors across the platform.

Bounding statement timeouts provides a hard ceiling: if a query stalls, PostgreSQL terminates execution with error `57014 (query_canceled)` and immediately releases table locks and connection pool slots.

---

### The limits production has (read 1 Jan 2027, row 457)

There is not one limit. Which one applies depends on who calls and what they call:

1. A function called through `supabase.rpc` that carries its own `statement_timeout` runs under that one.
2. Anything else through the REST route runs under the limit of the role in the key: `anon`, `authenticated` or `service_role`.
3. `authenticator`, the role PostgREST connects as, gives the limit only where the caller's role has none.

| Role or function | Limit | Where it is written |
| :--- | :--- | :--- |
| `authenticator` | 15 s | `20261105c` |
| `anon` | 15 s | `20261105c` |
| `authenticated` | 30 s | `20270101o`. `20261105c` says 15 s, which is no longer so. |
| `service_role` | 150 s | `20270101o`. Until then, nowhere. |
| `radar_location_groups` | 120 s | `20270101o`. `20261212b`, which creates it, sets none. |
| `job_function_facet_counts` | 150 s | `20261230d` |
| `analyze_after_ingest` | 120 s | `20270101o`. `20261112b` says 15 s and was never applied. |
| `jobs_matching_job_function_pill_count` | 900 ms | `20261224h` |
| `jobs_matching_job_function_count` | 900 ms | `20261224e`. `20261227a` drops it, and production still lists two such functions. |

Production has twelve functions with a limit of their own. The five above were reported by name or kind. Seven more carry one in
the migrations that create them, which makes twelve, but those seven names were not read back: `db_health_snapshot` (5 s),
`list_onboarding_resume_orphans` (5 s), `payment_page_accounts` (5 s), `fulfil_payment_page_payment` (15 s),
`fulfil_payment_order` (15 s), `fulfil_subscription_renewal` (15 s) and `handle_subscription_lifecycle_event` (15 s). The
verification query in section 6 lists the twelve.

What this means for anything new:

- The same query can stop at 15 seconds for a signed-out reader, 30 for a signed-in one and 150 for the server. Say which role a
  measurement used.
- A function with its own limit is not bound by the role's, in either direction. The two at 900 **milliseconds** are cut off long
  before the 15 seconds of the role. Read a count function's own limit before tuning it.
- The SQL endpoint the database work goes through stops at 150 seconds, and takes one statement per request with no transaction
  around it. A backfill or a check has to fit that.
- Raising a role's limit raises it for every function without its own. See the warning under `reindex_bloated_indexes` below.

Earlier text here said every RPC had 15 seconds whatever the SQL said. That was measured on 22 Dec 2026, when `service_role` had no
limit of its own, and it is not true now.

## 2. Invocation Route Classification & Mechanics

To apply timeouts correctly, execution must be distinguished by how callers connect to PostgreSQL:

### Route 1: Supabase REST API (`supabase.rpc`)
- **Callers**: `scripts/retention-cron.ts`, `scripts/ingest.ts`, Next.js API routes (`src/lib/...`).
- **Protocol**: HTTP POST to `/rest/v1/rpc/<func>`.
- **Mechanics**: PostgREST executes a single standalone `SELECT public.<func>(...)` command.
- **Function Timeout Support**: **Function-level `ALTER FUNCTION ... SET statement_timeout` IS fully supported and effective for REST RPC calls** per [Supabase documentation](https://supabase.com/docs/guides/database/postgres/timeouts). When PostgREST calls the function, PostgreSQL applies the function-level configuration parameter (`pg_proc.proconfig`) for that execution.
- **How that works**: a limit set on a function does not stop the statement that is already running it. Called from SQL, such a function runs on: measured 27 Dec 2026, one that declares `900ms` ran for 11.2 seconds. PostgREST is different. It reads the function's setting beforehand and applies it to the transaction, over the role's own ([PostgREST: transaction-scoped settings](https://docs.postgrest.org/en/v14/references/transactions.html)). So over REST a function's limit holds, and a direct connection has to set its own.
- **The ceiling is a role setting, not a gateway**: measured 22 Dec 2026, a 70-second `pg_sleep` called through `POST /rest/v1/rpc/...` with the service-role key was cancelled with `57014` after **15.8 seconds**. `service_role` had no limit then, so `authenticator`'s 15 seconds applied. It has 150 now.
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

- **`authenticator`**: the role PostgREST connects as. `statement_timeout = '15s'`, `lock_timeout = '5s'` and `idle_in_transaction_session_timeout = '60s'`, set in `20261105c_database_safety.sql`.
- **`anon`** 15 s and **`authenticated`** 30 s: PostgREST applies the limit of the role in the request's key, over `authenticator`'s.
- **`service_role`** 150 s: this page used to say it had none and so ran under 15. That was right until 22 Dec 2026 at least. No migration recorded the change, and `20270101o_statement_timeouts_as_live.sql` now does. That file never lowers a limit: it stops if production has a longer one.

---

## 4. Heavy RPC Catalog & Proposed Budgets

> **Not what production has.** `20261112b_statement_timeouts.sql` was never applied, and the live limits are in section 1. **Do not apply it as it stands**: it would take `analyze_after_ingest` from 120 s down to 15, and give functions that now run under the service role's 150 s a limit of 2 to 60.

> **Note on Budgets vs Measurements**: The values below represent **proposed operational safety budgets and bounding ceilings**, not measured production latency metrics. (Unverified "p99" figures have been removed per review discipline).

| Function Name & Argument Signature | Defining Migration | Workload Domain | Read / Maintenance | Proposed Timeout Budget | Rationale & Route Constraints |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `refresh_worldwide_company_counts()` | `20261101_lock_scraper_metadata.sql`, `20261106d_matview_refresh_log.sql` | Aggregate Snapshot | Read / Refresh Matview | **30s** | Refreshes materialized view across active listings. 30s bounds lock retention during peak load. |
| `db_health_snapshot()` | `20261108b_db_health_snapshot.sql` | Observability | Read-Only Snapshot | **5s** | Queries system statistics. Pre-existing 5s setting preserved from `20261108b`. |
| `analyze_after_ingest()` | `20261106q_analyze_after_ingest.sql` | Maintenance / Stats | Read / Stats Sampling | **15s** (live: 120s) | In production it samples `job_descriptions` and `companies`, **not `jobs`**, which the migration also lists. It is the only such function there: `analyze_jobs_stats` and `analyze_secondary_stats` do not exist. Invoked by `scripts/ingest.ts` over REST. |
| `dedupe_jobs_by_role(boolean)` | `20261107a_jobs_role_dedupe.sql` | Feed / Deduplication | Read Scan / Partition Ranking | **30s** | Scans and partitions active listings by role key. 30s bounds full scans. |
| `archive_expired_jobs(boolean, interval)` | `20261106l_job_archival.sql` | Retention & Archival | Read / Prune | **30s** | Moves inactive expired jobs past retention threshold. Invoked by `scripts/retention-cron.ts` over REST. |
| `reindex_bloated_indexes(integer, boolean)` | `20261106m_reindex_maintenance.sql` | Maintenance / Indexing | Reindex Loop | **none of its own (150s from the role)** | `pg_proc.proconfig` was `search_path=public` only on 22 Dec 2026, so the 60s in the migration was never applied. The ceiling is the calling role's, which was 15s then and is 150s now. See the last section: this function must not be given a longer leash, and it has been. |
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
3. **REST Invocation Ceiling**: Through `supabase.rpc` the ceiling is the calling role's limit, 150s for the service role. This page used to name a 60-second gateway here; section 2 has the measurement that showed there is none.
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
*On 1 Jan 2027*: `analyze_after_ingest()` has `statement_timeout = '120s'`, so this migration must not be applied as it stands.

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
- The 15-second cancel was therefore the only thing standing between this function and the feed going down for minutes. The weekly failure since 14 Dec was the timeout doing its job, not a fault in it.
- **That protection is ten times weaker since `service_role` got 150 seconds.** A call with `dry_run = false` through the service key can now hold `jobs` against readers for up to two and a half minutes before it is cancelled. Nothing in this repository makes that call any more. Do not make it by hand.

Raising `statement_timeout` for this function converts a harmless weekly failure into a guaranteed outage window. The repair is the other direction:

- `REINDEX INDEX CONCURRENTLY` does not block reads or writes. It cannot run inside a transaction block, which is why it cannot live inside this function, and why the loop has to leave the database rather than be given more time.
- The shape: a read-only function answers which indexes qualify (by measured bloat, not by size); the caller then issues one `REINDEX INDEX CONCURRENTLY <index>` per statement over a direct connection, with its own per-statement timeout, one or two per run, never two on the same table at once.
- That shape now exists (28 Dec 2026): `scripts/reindex-concurrently.ts` asks this function for candidates with `dry_run = true`, reads `public.index_maintenance_log` for when each index was last rebuilt, plans one index, and issues one `REINDEX INDEX CONCURRENTLY` through `psql` on its own connection with `statement_timeout = 300s` set for that statement only. The retention cron no longer calls this function to rebuild anything, and the workflow runs the rebuild as its own step so a failed rebuild fails the run instead of being swallowed.
- The plan is least-recently-rebuilt first, never-rebuilt ahead of everything, larger index breaking a tie, and never two indexes on the same table in one run (`src/lib/maintenance/reindexPlan.ts`). It has to be: the function orders by size descending, so a plan that just took the first row would rebuild `jobs_feed_covering_idx` every week and never touch the other twenty-two.
- The threshold stays a threshold, not a bloat measure. The function still selects by `pg_relation_size`, which is why `docs/db-health-probe.md` leaves physical bloat unmeasured; one index a week makes that tolerable rather than correct, and a bloat measure is a separate change.
