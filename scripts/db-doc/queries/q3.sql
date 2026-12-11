SELECT s.schemaname, s.relname, s.indexrelname, s.idx_scan, s.last_idx_scan, s.idx_tup_read, s.idx_tup_fetch,
 pg_relation_size(s.indexrelid) AS bytes,
 (SELECT i.indisvalid FROM pg_index i WHERE i.indexrelid=s.indexrelid) AS is_valid,
 (SELECT i.indisunique FROM pg_index i WHERE i.indexrelid=s.indexrelid) AS is_unique,
 (SELECT i.indisprimary FROM pg_index i WHERE i.indexrelid=s.indexrelid) AS is_pk,
 pg_get_indexdef(s.indexrelid) AS def
FROM pg_stat_user_indexes s ORDER BY bytes DESC;
