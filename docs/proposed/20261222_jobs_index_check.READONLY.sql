-- READ-ONLY. Changes nothing. Run in the Supabase SQL editor, one statement at a time.
-- Step 1 of docs/proposed/20261222_jobs_index_plan.NOT_APPLIED.sql: production has about 50 indexes on public.jobs
-- and the repository only knows about 40 of them, so the drop list has to come from here, not from the migrations.

-- 1. Every index on jobs. blocks_cheap_updates = true is the important column: a heartbeat changes last_seen_at and
--    expires_at, and ONE non-BRIN index that mentions either (key, INCLUDE, expression or WHERE) makes Postgres write
--    a new entry into EVERY index on the table.
SELECT c.relname                                              AS index_name,
       am.amname                                              AS type,
       am.amname <> 'brin'
         AND pg_get_indexdef(i.indexrelid) ~ '\m(last_seen_at|expires_at)\M' AS blocks_cheap_updates,
       s.idx_scan                                             AS times_used,
       s.last_idx_scan                                        AS last_used,
       pg_size_pretty(pg_relation_size(i.indexrelid))         AS size,
       i.indisunique                                          AS is_unique,
       con.conname                                            AS constraint_name,
       i.indisvalid                                           AS is_valid,
       pg_get_indexdef(i.indexrelid)                          AS definition
FROM pg_index i
JOIN pg_class c ON c.oid = i.indexrelid
JOIN pg_am am ON am.oid = c.relam
LEFT JOIN pg_stat_user_indexes s ON s.indexrelid = i.indexrelid
LEFT JOIN pg_constraint con ON con.conindid = i.indexrelid AND con.contype IN ('p', 'u')
WHERE i.indrelid = 'public.jobs'::regclass
ORDER BY 3 DESC, s.idx_scan ASC NULLS FIRST, pg_relation_size(i.indexrelid) DESC;

-- 2. How many updates are cheap today, since when, and on which Postgres version (16 or newer is needed).
SELECT current_setting('server_version')                                  AS postgres_version,
       t.n_tup_upd                                                        AS updates,
       round(100.0 * t.n_tup_hot_upd / nullif(t.n_tup_upd, 0), 1)         AS cheap_update_percent,
       t.n_live_tup, t.n_dead_tup, t.last_autovacuum,
       (SELECT reloptions FROM pg_class WHERE oid = t.relid)              AS table_options,
       (SELECT stats_reset FROM pg_stat_database WHERE datname = current_database()) AS counting_since
FROM pg_stat_user_tables t
WHERE t.relid = 'public.jobs'::regclass;

-- 3. The write statements. rows_per_call answers whether "84 ms per write" is one job or a batch of 50.
SELECT calls,
       round(mean_exec_time::numeric, 1)                                  AS ms_per_call,
       round(rows::numeric / nullif(calls, 0), 1)                         AS rows_per_call,
       round((total_exec_time / nullif(rows, 0))::numeric, 2)             AS ms_per_row,
       pg_size_pretty(wal_bytes)                                          AS wal_total,
       round((wal_bytes / nullif(rows, 0)) / 1024, 1)                     AS wal_kb_per_row,
       left(query, 160)                                                   AS query
FROM extensions.pg_stat_statements
WHERE query ~* '(update|insert into)\s+"?public"?\."?jobs"?\M'
ORDER BY total_exec_time DESC
LIMIT 15;
