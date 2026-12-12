SELECT calls, round(total_exec_time::numeric,1) AS total_ms, round(mean_exec_time::numeric,2) AS mean_ms, rows,
 round(100.0*shared_blks_hit/nullif(shared_blks_hit+shared_blks_read,0),1) AS hit_pct, left(query, 400) AS query
FROM pg_stat_statements WHERE query NOT ILIKE '%pg_%' ORDER BY total_exec_time DESC LIMIT 40;
