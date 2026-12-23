SELECT d.objoid::regclass::text AS tbl, a.attname AS col, d.description FROM pg_description d
JOIN pg_attribute a ON a.attrelid=d.objoid AND a.attnum=d.objsubid
JOIN pg_class c ON c.oid=d.objoid JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND d.objsubid>0 ORDER BY 1,2;
