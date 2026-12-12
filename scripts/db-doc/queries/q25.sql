SELECT c.relname AS tbl, count(*) AS cols FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND a.attnum>0 AND NOT a.attisdropped
AND c.relkind IN ('r','v','m') GROUP BY 1 ORDER BY 2 DESC;
