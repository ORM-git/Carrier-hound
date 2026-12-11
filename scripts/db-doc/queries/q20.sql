SELECT count(*) AS public_indexes,
 count(*) FILTER (WHERE idx_scan=0) AS never_scanned,
 sum(pg_relation_size(indexrelid)) FILTER (WHERE idx_scan=0) AS never_scanned_bytes,
 count(*) FILTER (WHERE idx_scan>0 AND idx_scan<100) AS under_100_scans
FROM pg_stat_user_indexes WHERE schemaname='public';
