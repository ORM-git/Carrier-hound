SELECT c.relname AS tbl, (SELECT count(*) FROM pg_index i WHERE i.indrelid=c.oid) AS indexes,
 coalesce(s.seq_scan,0) AS seq_scan, coalesce(s.idx_scan,0) AS idx_scan
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_stat_user_tables s ON s.relid=c.oid
WHERE n.nspname='public' AND c.relkind='r' ORDER BY 1;
